import 'server-only';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { aggregateCourier, toBig, type ShipmentFinancials } from './math';
import { listShipments } from './views';

/**
 * Shipping balances per courier (V3.4 SAL-11). READ-ONLY: it reads the authoritative accounting rows (shipments, COD
 * confirmations, adjustments, transfers, allocations, fee payments) and never writes. Money-moving actions stay in
 * accounting/service.ts with their existing permissions.
 *
 * Balances are all-time, as of now. The date range filters only the settlement history, because mixing windows would
 * make outstanding figures meaningless (a transfer received in January can settle a shipment handed over in December).
 *
 * Every figure is an integer IQD string. Obligations are never merged: merchant outstanding (courier owes the merchant)
 * and fees outstanding (merchant owes the courier, GROSS only) are reported separately, and the "net position" is kept
 * as their sum with the sign explained, as the courier statement already does.
 */

const SHIPMENT_TAKE = 50_000;
const HISTORY_LIMIT = 300;

export type ShippingBalanceFilters = { from?: Date; to?: Date };

export type CourierBalanceRow = {
  courierId: string;
  courier: string;
  active: boolean;
  shipments: number;
  handedOver: number;
  deliveredReported: number;
  partiallyRejected: number;
  rejected: number;
  returned: number;
  customerDeliveryFees: string;
  codExpected: string;
  codCollected: string | null;
  codAwaitingConfirmation: string;
  codNotCollectable: string;
  courierDue: string;
  transferGross: string;
  transfersAllocatedToShipments: string;
  unallocatedTransfers: string;
  merchantOutstanding: string;
  courierFeesDeductedFromCod: string;
  courierFeesPayableSeparately: string;
  rejectedReturnedFeesPayable: string;
  courierFeePayments: string;
  courierFeesOutstanding: string;
  netPosition: string;
};

export type TotalsRow = Omit<CourierBalanceRow, 'courierId' | 'courier' | 'active'>;

export type SettlementEvent = {
  at: string;
  kind: 'COD_CONFIRMED' | 'TRANSFER_RECEIVED' | 'TRANSFER_ALLOCATED' | 'FEE_PAID' | 'ADJUSTMENT';
  courier: string;
  reference: string;
  orderNumber: string | null;
  amount: string;
  detail: string;
};

export type ShippingBalanceCheck = { name: string; ok: boolean; detail: string };

export type ShippingBalances = {
  asOf: string;
  courierRows: CourierBalanceRow[];
  totals: TotalsRow;
  history: SettlementEvent[];
  historyTruncated: boolean;
  checks: ShippingBalanceCheck[];
  truncated: boolean;
};

function rangeOf(from?: Date, to?: Date): { gte?: Date; lte?: Date } | undefined {
  if (!from && !to) return undefined;
  return { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
}

function sumStr(values: Array<string | null | undefined>): string {
  return values.reduce((acc, v) => acc + (v === null || v === undefined ? BigInt(0) : toBig(v)), BigInt(0)).toString();
}

export async function getShippingBalances(actor: CurrentUser, filters: ShippingBalanceFilters = {}): Promise<ShippingBalances> {
  if (!actor.permissions.has(PERMISSIONS.FINANCE_VIEW)) throw errors.forbidden();
  const histRange = rangeOf(filters.from, filters.to);

  const couriers = await db.courier.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, active: true } });
  const shipments = await listShipments({ take: SHIPMENT_TAKE });
  const truncated = shipments.length >= SHIPMENT_TAKE;
  const remittances = await db.courierRemittance.findMany({
    select: { id: true, courierId: true, reference: true, grossAmount: true, receivedAt: true, method: true, allocations: { select: { allocatedAmount: true } } },
  });
  const feePayments = await db.courierFeePayment.findMany({ select: { courierId: true, amount: true } });

  const rowsByCourier = new Map<string, Array<{ s: (typeof shipments)[number]['shipment']; f: ShipmentFinancials }>>();
  for (const r of shipments) {
    const list = rowsByCourier.get(r.shipment.courierId) ?? [];
    list.push({ s: r.shipment, f: r.f });
    rowsByCourier.set(r.shipment.courierId, list);
  }

  const courierRows: CourierBalanceRow[] = couriers.map((c) => {
    const list = rowsByCourier.get(c.id) ?? [];
    const fs = list.map((x) => x.f);
    const feeTotal = feePayments.filter((p) => p.courierId === c.id).reduce((acc, p) => acc + toBig(p.amount.toFixed(0)), BigInt(0)).toString();
    const agg = aggregateCourier(fs, feeTotal);
    const notCollectable = list.filter((x) => x.s.deliveryStatus === 'REJECTED' || x.s.deliveryStatus === 'RETURNED');
    const awaiting = list.filter((x) => x.f.codCollected === null && x.s.deliveryStatus !== 'REJECTED' && x.s.deliveryStatus !== 'RETURNED');
    const remit = remittances.filter((r) => r.courierId === c.id);
    const gross = sumStr(remit.map((r) => r.grossAmount.toFixed(0)));
    const allocatedFromTransfers = sumStr(remit.flatMap((r) => r.allocations.map((a) => a.allocatedAmount.toFixed(0))));
    const count = (st: string) => list.filter((x) => x.s.deliveryStatus === st).length;
    return {
      courierId: c.id,
      courier: c.name,
      active: c.active,
      shipments: list.length,
      handedOver: count('HANDED_OVER'),
      deliveredReported: count('DELIVERED_REPORTED'),
      partiallyRejected: count('PARTIALLY_REJECTED'),
      rejected: count('REJECTED'),
      returned: count('RETURNED'),
      customerDeliveryFees: agg.customerDeliveryFees,
      codExpected: agg.codExpected,
      codCollected: agg.codCollected,
      codAwaitingConfirmation: sumStr(awaiting.map((x) => x.f.codExpected)),
      codNotCollectable: sumStr(notCollectable.map((x) => x.f.codExpected)),
      courierDue: agg.courierDue,
      transferGross: gross,
      transfersAllocatedToShipments: agg.transfersReceived,
      unallocatedTransfers: (toBig(gross) - toBig(allocatedFromTransfers)).toString(),
      merchantOutstanding: agg.merchantOutstanding,
      courierFeesDeductedFromCod: agg.courierFeesDeductedFromCod,
      courierFeesPayableSeparately: agg.courierFeesPayableSeparately,
      rejectedReturnedFeesPayable: sumStr(notCollectable.map((x) => x.f.courierFeePayableSeparately)),
      courierFeePayments: agg.courierFeePayments,
      courierFeesOutstanding: agg.courierFeesOutstanding,
      netPosition: agg.netPosition,
    };
  });

  const money = (key: keyof CourierBalanceRow) => sumStr(courierRows.map((r) => r[key] as string | null));
  const countOf = (key: keyof CourierBalanceRow) => courierRows.reduce((acc, r) => acc + (r[key] as number), 0);
  const totals: ShippingBalances['totals'] = {
    shipments: countOf('shipments'),
    handedOver: countOf('handedOver'),
    deliveredReported: countOf('deliveredReported'),
    partiallyRejected: countOf('partiallyRejected'),
    rejected: countOf('rejected'),
    returned: countOf('returned'),
    customerDeliveryFees: money('customerDeliveryFees'),
    codExpected: money('codExpected'),
    codCollected: courierRows.some((r) => r.codCollected !== null) ? money('codCollected') : null,
    codAwaitingConfirmation: money('codAwaitingConfirmation'),
    codNotCollectable: money('codNotCollectable'),
    courierDue: money('courierDue'),
    transferGross: money('transferGross'),
    transfersAllocatedToShipments: money('transfersAllocatedToShipments'),
    unallocatedTransfers: money('unallocatedTransfers'),
    merchantOutstanding: money('merchantOutstanding'),
    courierFeesDeductedFromCod: money('courierFeesDeductedFromCod'),
    courierFeesPayableSeparately: money('courierFeesPayableSeparately'),
    rejectedReturnedFeesPayable: money('rejectedReturnedFeesPayable'),
    courierFeePayments: money('courierFeePayments'),
    courierFeesOutstanding: money('courierFeesOutstanding'),
    netPosition: money('netPosition'),
  } satisfies TotalsRow;

  /* ---------------------------------------------------------- independent cross-checks (all-time figures) */
  const shipmentCollected = shipments.reduce((acc, r) => acc + (r.f.codCollected === null ? BigInt(0) : toBig(r.f.codCollected)), BigInt(0)).toString();
  const shipmentTransfers = shipments.reduce((acc, r) => acc + toBig(r.f.transfersReceived), BigInt(0)).toString();
  const allocationsAll = await db.remittanceAllocation.aggregate({ _sum: { allocatedAmount: true } });
  const allocTotal = (allocationsAll._sum.allocatedAmount ?? new Prisma.Decimal(0)).toFixed(0);
  const overAllocated = shipments.filter((r) => r.f.courierDue !== null && toBig(r.f.transfersReceived) > toBig(r.f.courierDue)).length;
  const remitOver = remittances.filter((r) => r.allocations.reduce((a, x) => a + toBig(x.allocatedAmount.toFixed(0)), BigInt(0)) > toBig(r.grossAmount.toFixed(0))).length;
  const feeOver = courierRows.filter((r) => toBig(r.courierFeesOutstanding) < BigInt(0)).length;
  const identityBreaks = courierRows.filter((r) => toBig(r.courierDue) - toBig(r.transfersAllocatedToShipments) !== toBig(r.merchantOutstanding)).length;
  const checks: ShippingBalanceCheck[] = [
    { name: 'Collected COD total equals the sum of shipment rows', ok: totals.codCollected === null || totals.codCollected === shipmentCollected, detail: `${totals.codCollected ?? 'none'} vs ${shipmentCollected}` },
    { name: 'Transfers allocated to shipments equal transfers allocated from remittances', ok: shipmentTransfers === allocTotal, detail: `${shipmentTransfers} vs ${allocTotal}` },
    { name: 'Transfers allocated to shipments equal the courier totals', ok: totals.transfersAllocatedToShipments === shipmentTransfers, detail: `${totals.transfersAllocatedToShipments} vs ${shipmentTransfers}` },
    { name: 'Courier due minus allocated transfers equals merchant outstanding (per courier)', ok: identityBreaks === 0, detail: `${identityBreaks} courier(s) break the identity` },
    { name: 'No shipment allocated above its courier due', ok: overAllocated === 0, detail: `${overAllocated} shipment(s) over-allocated` },
    { name: 'No transfer allocated above its gross amount', ok: remitOver === 0, detail: `${remitOver} transfer(s) over-allocated` },
    { name: 'No courier has fee payments above the fee payable', ok: feeOver === 0, detail: `${feeOver} courier(s) overpaid fees` },
  ];

  /* ---------------------------------------------------------- settlement history (filtered by the date range) */
  const remitRows = await db.courierRemittance.findMany({
    where: histRange ? { receivedAt: histRange } : {},
    include: { courier: { select: { name: true } }, allocations: { include: { shipment: { select: { order: { select: { orderNumber: true } } } } } } },
    orderBy: { receivedAt: 'desc' },
    take: HISTORY_LIMIT,
  });
  const feeRows = await db.courierFeePayment.findMany({
    where: histRange ? { paidAt: histRange } : {},
    include: { courier: { select: { name: true } } },
    orderBy: { paidAt: 'desc' },
    take: HISTORY_LIMIT,
  });
  const codRows = await db.courierFinancialEvent.findMany({
    where: { eventType: 'COD_COLLECTED', ...(histRange ? { occurredAt: histRange } : {}) },
    include: { shipment: { select: { order: { select: { orderNumber: true } }, courier: { select: { name: true } } } } },
    orderBy: { occurredAt: 'desc' },
    take: HISTORY_LIMIT,
  });
  const adjRows = await db.financialAdjustment.findMany({
    where: histRange ? { createdAt: histRange } : {},
    include: { shipment: { select: { order: { select: { orderNumber: true } }, courier: { select: { name: true } } } } },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_LIMIT,
  });

  const events: SettlementEvent[] = [];
  for (const r of remitRows) {
    events.push({ at: r.receivedAt.toISOString(), kind: 'TRANSFER_RECEIVED', courier: r.courier.name, reference: r.reference, orderNumber: null, amount: r.grossAmount.toFixed(0), detail: r.method });
    for (const a of r.allocations) {
      events.push({ at: a.createdAt.toISOString(), kind: 'TRANSFER_ALLOCATED', courier: r.courier.name, reference: r.reference, orderNumber: a.shipment.order.orderNumber, amount: a.allocatedAmount.toFixed(0), detail: 'allocated to shipment' });
    }
  }
  for (const p of feeRows) events.push({ at: p.paidAt.toISOString(), kind: 'FEE_PAID', courier: p.courier.name, reference: p.reference, orderNumber: null, amount: p.amount.toFixed(0), detail: 'courier fee (GROSS)' });
  for (const e of codRows) {
    events.push({ at: e.occurredAt.toISOString(), kind: 'COD_CONFIRMED', courier: e.shipment.courier.name, reference: e.reference ?? '', orderNumber: e.shipment.order.orderNumber, amount: e.amount.toFixed(0), detail: 'collection confirmed' });
  }
  for (const a of adjRows) {
    events.push({ at: a.createdAt.toISOString(), kind: 'ADJUSTMENT', courier: a.shipment.courier.name, reference: a.id.slice(0, 8), orderNumber: a.shipment.order.orderNumber, amount: a.signedAmount.toFixed(0), detail: a.type });
  }
  events.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  const history = events.slice(0, HISTORY_LIMIT);

  return {
    asOf: new Date().toISOString(),
    courierRows,
    totals,
    history,
    historyTruncated: events.length > HISTORY_LIMIT,
    checks,
    truncated,
  };
}
