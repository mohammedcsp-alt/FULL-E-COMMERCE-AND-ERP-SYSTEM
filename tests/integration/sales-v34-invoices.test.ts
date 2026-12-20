import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { listSalesInvoices, getSalesInvoice, recordInvoicePrint } from '@/modules/sales/invoices';
import { getSalesCounters } from '@/modules/sales/counters';
import { PERMISSIONS } from '@/lib/rbac';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

async function invoiceForNewOrder() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('V34 COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'v34 fixture' });
  const item = await makeSku({ nameEn: uniq('V34 ITEM '), physical: 50 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 2 }]);
  await db.$transaction((tx) =>
    createShipmentForHandover(tx, {
      order: { id: order.id, shippingFee: order.shippingFee, governorateId: order.governorateId, orderNumber: order.orderNumber },
      acceptedLines: order.items.map((i) => ({ skuId: i.skuId, sku: i.skuSnapshot, title: i.titleSnapshot, unitPrice: i.unitPrice, qty: i.qty })),
      courierId: courier.id,
      trackingNote: null,
      actorId: manager.id,
    }),
  );
  const invoice = await db.salesInvoice.findFirstOrThrow({ where: { orderId: order.id, revision: 1 } });
  return { invoice, manager, order };
}

describe('V3.4 Sales invoices: list, detail and print count (SAL-06)', () => {
  it('lists the issued invoice and finds it by order number', async () => {
    const { invoice, order } = await invoiceForNewOrder();
    const byOrder = await listSalesInvoices({ q: order.orderNumber, status: '', page: 1, pageSize: 25 });
    expect(byOrder.items.map((i) => i.id)).toContain(invoice.id);
    const issuedOnly = await listSalesInvoices({ q: order.orderNumber, status: 'ISSUED', page: 1, pageSize: 25 });
    expect(issuedOnly.items.every((i) => i.status === 'ISSUED')).toBe(true);
  });

  it('detail returns lines, totals and revision history; unknown id is NOT_FOUND', async () => {
    const { invoice } = await invoiceForNewOrder();
    const detail = await getSalesInvoice(invoice.id);
    expect(detail.grandTotal).toBe(invoice.grandTotal.toFixed(0));
    expect(detail.lines.length).toBeGreaterThan(0);
    expect(detail.revisions.map((r) => r.revision)).toEqual([1]);
    await expect(getSalesInvoice(randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('each print increments printCount exactly once and writes an audit row', async () => {
    const { invoice, manager } = await invoiceForNewOrder();
    expect(await recordInvoicePrint(invoice.id, manager.id)).toBe(1);
    expect(await recordInvoicePrint(invoice.id, manager.id)).toBe(2);
    const row = await db.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(row.printCount).toBe(2);
    // the financial fields are untouched by printing
    expect(row.grandTotal.toFixed(0)).toBe(invoice.grandTotal.toFixed(0));
    const audits = await db.auditLog.count({ where: { action: 'sales.invoice.print', entityId: invoice.id } });
    expect(audits).toBe(2);
  });

  it('printing an unknown invoice is rejected and changes nothing', async () => {
    const { manager } = await invoiceForNewOrder();
    await expect(recordInvoicePrint(randomUUID(), manager.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('V3.4 Sales navigation counters (D-SAL-09)', () => {
  it('counts customers awaiting approval from real rows, and omits counters the viewer cannot see', async () => {
    const pending = await db.user.count({ where: { userType: 'CUSTOMER', status: 'APPROVAL_PENDING' } });
    const all = await getSalesCounters(new Set([PERMISSIONS.CUSTOMER_VIEW, PERMISSIONS.ORDER_VIEW]));
    expect(all.customersAwaitingApproval).toBe(pending);
    expect(typeof all.salesOrdersRequiringAction).toBe('number');
    const none = await getSalesCounters(new Set());
    expect(none).toEqual({});
    const onlyCustomers = await getSalesCounters(new Set([PERMISSIONS.CUSTOMER_VIEW]));
    expect(onlyCustomers.salesOrdersRequiringAction).toBeUndefined();
  });

  it('counts orders on hold or with a cancellation decision pending', async () => {
    const { order } = await invoiceForNewOrder();
    const before = (await getSalesCounters(new Set([PERMISSIONS.ORDER_VIEW]))).salesOrdersRequiringAction ?? 0;
    await db.order.update({ where: { id: order.id }, data: { status: 'ON_HOLD_LOCAL' } });
    const after = (await getSalesCounters(new Set([PERMISSIONS.ORDER_VIEW]))).salesOrdersRequiringAction ?? 0;
    expect(after).toBe(before + 1);
    await db.order.update({ where: { id: order.id }, data: { status: 'SUBMITTED' } });
  });
});

