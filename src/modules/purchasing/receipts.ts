import 'server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { lockBalances, syncAlerts } from '@/modules/inventory/inventory';
import { acceptedQty, allocateExpense, applyMwacReceipt, landedUnitCost, type AllocationLine, type AllocationMethod } from './costing';

/**
 * Goods receipts (PUR). Posting a receipt:
 * - is idempotent on idempotencyKey (a replay returns the original receipt, never a second one);
 * - never receives more than the ordered quantity in total (partial receiving is allowed);
 * - splits each line into accepted, rejected and damaged. Only accepted units enter physical stock (movement
 *   PURCHASE_RECEIPT) and the moving weighted average cost. Rejected and damaged units are recorded only;
 * - uses one landed unit cost per PO line: (purchase value + allocated landed expenses) / qty ordered.
 * All writes happen in one transaction with the PO row locked.
 */

const qty = z.number().int().min(0).max(100_000);

export const receiptSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  receivedAt: z.coerce.date().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  lines: z
    .array(
      z.object({
        lineNo: z.number().int().min(1),
        qtyReceived: qty,
        qtyRejected: qty.default(0),
        qtyDamaged: qty.default(0),
      }),
    )
    .min(1)
    .max(200),
});

/** Parses "LINE_NO,RECEIVED[,REJECTED[,DAMAGED]]" lines for the receipt form. */
export function parseReceiptText(text: string): Array<{ lineNo: number; qtyReceived: number; qtyRejected: number; qtyDamaged: number }> {
  const rows: Array<{ lineNo: number; qtyReceived: number; qtyRejected: number; qtyDamaged: number }> = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[,\t ]+/).map(Number);
    if (parts.length < 2 || parts.length > 4 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
      throw errors.validation(`Line ${index + 1}: use "LINE,RECEIVED[,REJECTED[,DAMAGED]]" with whole numbers`);
    }
    rows.push({ lineNo: parts[0]!, qtyReceived: parts[1]!, qtyRejected: parts[2] ?? 0, qtyDamaged: parts[3] ?? 0 });
  }
  if (rows.length === 0) throw errors.validation("Enter at least one line");
  return rows;
}

function requirePerm(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

const money = (v: Prisma.Decimal | string | number) => new Prisma.Decimal(v);
const round4 = (v: Prisma.Decimal) => v.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

/** Moves accepted units into physical stock as a PURCHASE_RECEIPT movement (same locking rules as adjustments). */
export async function receivePhysical(tx: Tx, input: { skuId: string; qty: number; note: string; actorId: string }) {
  if (input.qty <= 0) return;
  const balances = await lockBalances(tx, [input.skuId]);
  const b = balances.get(input.skuId)!;
  const after = b.physicalOnHand + input.qty;
  await tx.inventoryBalance.update({ where: { skuId: input.skuId }, data: { physicalOnHand: after, version: { increment: 1 } } });
  await tx.inventoryMovement.create({
    data: { skuId: input.skuId, qtyDelta: input.qty, balanceAfter: after, movementType: 'PURCHASE_RECEIPT', actorId: input.actorId, note: input.note },
  });
  await syncAlerts(tx, [input.skuId]);
}

export async function postGoodsReceipt(actor: CurrentUser, poId: string, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = receiptSchema.parse(raw);
  for (const l of input.lines) {
    if (l.qtyRejected + l.qtyDamaged > l.qtyReceived) throw errors.validation(`Line ${l.lineNo}: rejected and damaged cannot exceed received`);
  }

  return db.$transaction(async (tx) => {
    // Replay of the same request: return the original receipt and change nothing.
    const replay = await tx.goodsReceipt.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (replay) {
      if (replay.purchaseOrderId !== poId) throw errors.conflict('This idempotency key belongs to another purchase order');
      return { receiptId: replay.id, grNumber: replay.grNumber, replayed: true };
    }

    await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId}::uuid FOR UPDATE`;
    const po = await tx.purchaseOrder.findUnique({
      where: { id: poId },
      include: { lines: { orderBy: { lineNo: 'asc' }, include: { sku: { select: { sku: true } } } }, expenses: true },
    });
    if (!po) throw errors.notFound('Purchase order not found');
    if (po.status !== 'APPROVED' && po.status !== 'PARTIALLY_RECEIVED') throw errors.conflict('Goods can only be received on an approved purchase order');

    const fx = money(po.fxRateToIqd);
    // Purchase value per line in IQD (after discount) and the landed-cost allocation of all expenses.
    const allocLines: AllocationLine[] = po.lines.map((l) => ({
      id: l.id,
      valueIqd: money(l.qtyOrdered).mul(money(l.unitCost).minus(money(l.discount))).mul(fx),
      qty: l.qtyOrdered,
      weightKg: l.weightKg ? money(l.weightKg) : null,
    }));
    const allocated = new Map<string, Prisma.Decimal>();
    for (const e of po.expenses) {
      const perLine = allocateExpense(allocLines, e.amountIqd, e.allocation as AllocationMethod);
      for (const [lineId, amount] of perLine) allocated.set(lineId, (allocated.get(lineId) ?? money(0)).plus(amount));
    }

    const byLineNo = new Map(po.lines.map((l) => [l.lineNo, l]));
    const planned = input.lines.filter((l) => l.qtyReceived > 0);
    if (planned.length === 0) throw errors.validation('Enter at least one received quantity');
    for (const l of planned) {
      const line = byLineNo.get(l.lineNo);
      if (!line) throw errors.validation(`Unknown line ${l.lineNo}`);
      const remaining = line.qtyOrdered - line.qtyReceived;
      if (l.qtyReceived > remaining) throw errors.conflict(`${line.sku.sku}: only ${remaining} units remain to receive`, { remaining });
    }

    const grNumber = `GR-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const receivedAt = input.receivedAt ?? new Date();
    const receipt = await tx.goodsReceipt.create({
      data: {
        grNumber,
        purchaseOrderId: po.id,
        idempotencyKey: input.idempotencyKey,
        receivedAt,
        note: input.note ?? null,
        createdById: actor.id,
      },
    });

    for (const l of planned) {
      const line = byLineNo.get(l.lineNo)!;
      const accepted = acceptedQty(l.qtyReceived, l.qtyRejected, l.qtyDamaged);
      const purchaseUnitIqd = round4(money(line.unitCost).minus(money(line.discount)).mul(fx));
      const unitLandedIqd = landedUnitCost(allocLines.find((a) => a.id === line.id)!.valueIqd, allocated.get(line.id) ?? money(0), line.qtyOrdered);
      const grLine = await tx.goodsReceiptLine.create({
        data: {
          goodsReceiptId: receipt.id,
          purchaseOrderLineId: line.id,
          skuId: line.skuId,
          qtyReceived: l.qtyReceived,
          qtyAccepted: accepted,
          qtyRejected: l.qtyRejected,
          qtyDamaged: l.qtyDamaged,
          unitLandedCostIqd: unitLandedIqd.toFixed(4),
          unitCostIqd: purchaseUnitIqd.toFixed(4),
        },
      });

      await tx.purchaseOrderLine.update({
        where: { id: line.id },
        data: { qtyReceived: { increment: l.qtyReceived }, qtyRejected: { increment: l.qtyRejected }, qtyDamaged: { increment: l.qtyDamaged } },
      });

      if (accepted > 0) {
        await receivePhysical(tx, { skuId: line.skuId, qty: accepted, note: `${grNumber} · ${po.poNumber}`, actorId: actor.id });
        const state = await tx.skuCostState.upsert({ where: { skuId: line.skuId }, create: { skuId: line.skuId }, update: {} });
        const step = applyMwacReceipt({ qty: state.onHandQtyForCost, avgCostIqd: money(state.avgCostIqd) }, accepted, unitLandedIqd);
        await tx.skuCostState.update({
          where: { skuId: line.skuId },
          data: {
            onHandQtyForCost: step.newQty,
            avgCostIqd: step.newAvgCostIqd.toFixed(4),
            lastPurchaseCostIqd: purchaseUnitIqd.toFixed(4),
            lastLandedCostIqd: unitLandedIqd.toFixed(4),
            version: { increment: 1 },
          },
        });
        await tx.purchaseCostHistory.create({
          data: {
            skuId: line.skuId,
            goodsReceiptLineId: grLine.id,
            qtyAccepted: accepted,
            unitLandedCostIqd: unitLandedIqd.toFixed(4),
            previousAvgCostIqd: step.previousAvgCostIqd.toFixed(4),
            newAvgCostIqd: step.newAvgCostIqd.toFixed(4),
            previousQtyForCost: step.previousQty,
            newQtyForCost: step.newQty,
            rateToIqd: fx.toFixed(6),
          },
        });
      }
    }

    const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    const complete = lines.every((l) => l.qtyReceived >= l.qtyOrdered);
    await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED', version: { increment: 1 } } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'goods_receipt.post',
      entityType: 'purchase_order',
      entityId: po.id,
      after: { grNumber, lines: planned.length, complete },
      ip,
    });
    return { receiptId: receipt.id, grNumber, replayed: false };
  });
}
