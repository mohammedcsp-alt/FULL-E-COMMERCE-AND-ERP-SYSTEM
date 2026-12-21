import 'server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { createApprovalRequestInTx } from '@/modules/sales/approvals';
import { deductForPurchaseReturn } from '@/modules/inventory/inventory';

/**
 * Purchase returns (goods sent back to a supplier from accepted receipts).
 * Maker-checker (ApprovalKind PURCHASE_RETURN):
 *  1. Request: claims the units on their PO lines (qtyReturned) so two pending returns cannot exceed what was accepted.
 *     Nothing moves in stock or in the ledger yet.
 *  2. Approval (by a different purchase.approve holder): removes the units from physical stock (PURCHASE_RETURN
 *     movement; never negative; live reservations protected), lowers the cost-state quantity, and keeps the moving
 *     weighted average cost unchanged. The units are valued at that average (inventoryValueIqd). Issues a supplier
 *     credit note at the purchase price paid in IQD, which reduces what we owe that supplier.
 *  3. Rejection: releases the claimed units.
 */

export const returnRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  lines: z
    .array(z.object({ poLineNo: z.number().int().min(1), qty: z.number().int().min(1).max(100_000) }))
    .min(1)
    .max(200),
});

function requirePerm(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

const money = (v: Prisma.Decimal | string | number) => new Prisma.Decimal(v);
const round4 = (v: Prisma.Decimal) => v.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

function newCode(prefix: string) {
  return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

export async function requestPurchaseReturn(actor: CurrentUser, poId: string, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = returnRequestSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId}::uuid FOR UPDATE`;
    const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: { include: { sku: { select: { sku: true } } } } } });
    if (!po) throw errors.notFound('Purchase order not found');
    if (!['PARTIALLY_RECEIVED', 'RECEIVED'].includes(po.status)) throw errors.conflict('Only received purchase orders can have goods returned');
    const byNo = new Map(po.lines.map((l) => [l.lineNo, l]));
    const fx = money(po.fxRateToIqd);
    const seen = new Set<number>();
    const prepared = input.lines.map((l) => {
      if (seen.has(l.poLineNo)) throw errors.validation(`Line ${l.poLineNo} appears twice`);
      seen.add(l.poLineNo);
      const line = byNo.get(l.poLineNo);
      if (!line) throw errors.validation(`Unknown purchase order line ${l.poLineNo}`);
      const accepted = line.qtyReceived - line.qtyRejected - line.qtyDamaged;
      const returnable = accepted - line.qtyReturned;
      if (l.qty > returnable) throw errors.conflict(`${line.sku.sku}: only ${returnable} accepted units can still be returned`, { returnable });
      const unitCredit = round4(money(line.unitCost).minus(money(line.discount)).mul(fx));
      return { line, qty: l.qty, unitCredit };
    });

    for (const p of prepared) {
      await tx.purchaseOrderLine.update({ where: { id: p.line.id }, data: { qtyReturned: { increment: p.qty } } });
    }
    const totalQty = prepared.reduce((a, p) => a + p.qty, 0);
    const creditAmount = prepared.reduce((a, p) => a.plus(money(p.unitCredit).mul(p.qty)), money(0));
    const ret = await tx.purchaseReturn.create({
      data: {
        code: newCode('PRET'),
        purchaseOrderId: po.id,
        supplierId: po.supplierId,
        status: 'PENDING_APPROVAL',
        reason: input.reason,
        totalQty,
        creditAmountIqd: round4(creditAmount).toFixed(4),
        makerId: actor.id,
        lines: {
          create: prepared.map((p) => ({
            purchaseOrderLineId: p.line.id,
            skuId: p.line.skuId,
            qty: p.qty,
            unitCreditIqd: p.unitCredit.toFixed(4),
          })),
        },
      },
    });
    const approval = await createApprovalRequestInTx(tx, {
      kind: 'PURCHASE_RETURN',
      subjectType: 'purchase_return',
      subjectId: ret.id,
      payload: { code: ret.code, totalQty, creditAmountIqd: round4(creditAmount).toFixed(4), purchaseOrder: po.poNumber } satisfies Prisma.InputJsonValue,
      reason: input.reason,
      makerId: actor.id,
      idempotencyKey: `pret-request:${ret.id}`,
    });
    const linked = await tx.purchaseReturn.update({ where: { id: ret.id }, data: { approvalRequestId: approval.id } });
    await writeAudit(tx, { actorId: actor.id, action: 'purchase_return.request', entityType: 'purchase_return', entityId: ret.id, after: { code: ret.code, totalQty }, reason: input.reason, ip });
    return linked;
  });
}

/** Approval effect: removes stock, updates the cost state, and issues the credit note. Runs inside decideApproval. */
export async function applyPurchaseReturnInTx(tx: Tx, subjectId: string, checkerId: string, actorPermissions: ReadonlySet<string>) {
  if (!actorPermissions.has(PERMISSIONS.PURCHASE_APPROVE)) throw errors.forbidden();
  await tx.$queryRaw`SELECT "id" FROM "purchase_returns" WHERE "id" = ${subjectId}::uuid FOR UPDATE`;
  const ret = await tx.purchaseReturn.findUnique({ where: { id: subjectId }, include: { lines: true, purchaseOrder: { select: { poNumber: true } } } });
  if (!ret) throw errors.notFound('Purchase return not found');
  if (ret.status !== 'PENDING_APPROVAL') throw errors.conflict('This purchase return is already decided');

  let inventoryValue = money(0);
  for (const line of ret.lines) {
    await deductForPurchaseReturn(tx, { skuId: line.skuId, qty: line.qty, note: `${ret.code} · ${ret.purchaseOrder.poNumber}`, actorId: checkerId });
    const state = await tx.skuCostState.upsert({ where: { skuId: line.skuId }, create: { skuId: line.skuId }, update: {} });
    // Outflow at the moving average: the average itself does not change, only the quantity it applies to.
    const avg = money(state.avgCostIqd);
    const newQty = Math.max(0, state.onHandQtyForCost - line.qty);
    await tx.skuCostState.update({ where: { skuId: line.skuId }, data: { onHandQtyForCost: newQty, version: { increment: 1 } } });
    const value = round4(avg.mul(line.qty));
    inventoryValue = inventoryValue.plus(value);
    await tx.purchaseReturnLine.update({ where: { id: line.id }, data: { avgCostIqd: avg.toFixed(4) } });
  }

  const creditNo = newCode('SCN');
  await tx.supplierCreditNote.create({
    data: {
      creditNo,
      supplierId: ret.supplierId,
      purchaseReturnId: ret.id,
      amountIqd: ret.creditAmountIqd,
      reason: `${ret.code}: ${ret.reason}`,
      createdById: checkerId,
    },
  });
  await tx.purchaseReturn.update({
    where: { id: ret.id },
    data: { status: 'APPROVED', checkerId, decidedAt: new Date(), inventoryValueIqd: round4(inventoryValue).toFixed(4) },
  });
  await writeAudit(tx, {
    actorId: checkerId,
    action: 'purchase_return.approve',
    entityType: 'purchase_return',
    entityId: ret.id,
    after: { creditNo, creditAmountIqd: ret.creditAmountIqd.toFixed(4), inventoryValueIqd: round4(inventoryValue).toFixed(4), totalQty: ret.totalQty },
  });
  return ret.id;
}

/** Rejection effect: releases the claimed units so they can be requested again. */
export async function rejectPurchaseReturnInTx(tx: Tx, subjectId: string, checkerId: string) {
  await tx.$queryRaw`SELECT "id" FROM "purchase_returns" WHERE "id" = ${subjectId}::uuid FOR UPDATE`;
  const ret = await tx.purchaseReturn.findUnique({ where: { id: subjectId }, include: { lines: true } });
  if (!ret) throw errors.notFound('Purchase return not found');
  if (ret.status !== 'PENDING_APPROVAL') throw errors.conflict('This purchase return is already decided');
  for (const line of ret.lines) {
    await tx.purchaseOrderLine.update({ where: { id: line.purchaseOrderLineId }, data: { qtyReturned: { decrement: line.qty } } });
  }
  await tx.purchaseReturn.update({ where: { id: subjectId }, data: { status: 'REJECTED', checkerId, decidedAt: new Date() } });
}

export async function getPurchaseReturn(actor: CurrentUser, id: string) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const ret = await db.purchaseReturn.findUnique({
    where: { id },
    include: {
      lines: { include: { sku: { select: { sku: true, nameEn: true } }, purchaseOrderLine: { select: { lineNo: true } } } },
      supplier: { select: { id: true, nameEn: true } },
      purchaseOrder: { select: { id: true, poNumber: true } },
      creditNote: true,
    },
  });
  if (!ret) throw errors.notFound('Purchase return not found');
  return ret;
}

export async function listPurchaseReturns(actor: CurrentUser, params: { page: number; pageSize: number }) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const [rows, total] = await Promise.all([
    db.purchaseReturn.findMany({ orderBy: { createdAt: 'desc' }, skip: (params.page - 1) * params.pageSize, take: params.pageSize, include: { supplier: { select: { nameEn: true } } } }),
    db.purchaseReturn.count(),
  ]);
  return { rows, total };
}

export async function listSupplierCreditNotes(actor: CurrentUser, supplierId?: string) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  return db.supplierCreditNote.findMany({ where: supplierId ? { supplierId } : {}, orderBy: { createdAt: 'desc' }, take: 200, include: { supplier: { select: { nameEn: true } } } });
}
