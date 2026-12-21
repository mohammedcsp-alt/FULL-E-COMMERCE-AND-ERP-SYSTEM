import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import type { ApprovalRequest } from '@prisma/client';
import { createApprovalRequestInTx } from '@/modules/sales/approvals';
import { allocateBackorders } from '@/modules/sales/backorders';
import { adjustPhysical, lockBalances } from './inventory';

/**
 * Manual stock adjustments. Mandatory maker-checker for every change, regardless of value or quantity:
 *  1. Request (any holder of inventory.adjust): records the intent only. No stock moves, no valuation row.
 *  2. Approval (a different holder of inventory.adjust, via approval.decide): applies the change through adjustPhysical,
 *     which enforces no-negative, reserved protection, the moving average rule, and the valuation record.
 *  3. Rejection: nothing changes.
 * Every entry point (direct SKU route, CSV import stock column, stock counts) goes through this or an approved request.
 */

export const stockAdjustRequestSchema = z.object({
  mode: z.enum(['SET', 'DELTA']),
  value: z.number().int().min(-1_000_000).max(1_000_000),
  reason: z.string().trim().min(3).max(500),
});

export type StockAdjustRequestInput = z.infer<typeof stockAdjustRequestSchema>;

type Payload = StockAdjustRequestInput & { physicalAtRequest: number; reservedAtRequest: number; sourceTimestamp?: string | null };

export function targetPhysical(mode: 'SET' | 'DELTA', current: number, value: number) {
  return mode === 'SET' ? value : current + value;
}

/** Creates the approval request. The early check is advisory only: the approver's apply re-checks everything under lock. */
export async function requestStockAdjustment(actor: CurrentUser, skuId: string, raw: unknown) {
  if (!actor.permissions.has(PERMISSIONS.INVENTORY_ADJUST)) throw errors.forbidden();
  const input = stockAdjustRequestSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const sku = await tx.sku.findFirst({ where: { id: skuId, deletedAt: null }, select: { id: true, sku: true } });
    if (!sku) throw errors.notFound('SKU not found');
    const balances = await lockBalances(tx, [skuId]);
    const b = balances.get(skuId)!;
    const target = targetPhysical(input.mode, b.physicalOnHand, input.value);
    if (target < 0) throw errors.validation('The requested physical quantity would be negative');
    if (target < b.reservedQty) throw errors.validation(`The requested quantity would drop below the ${b.reservedQty} units reserved for customers`);
    const payload: Payload = { ...input, physicalAtRequest: b.physicalOnHand, reservedAtRequest: b.reservedQty };
    const request = await createApprovalRequestInTx(tx, {
      kind: 'STOCK_ADJUST',
      subjectType: 'sku',
      subjectId: skuId,
      payload: { ...payload } as unknown as import('@prisma/client').Prisma.InputJsonValue,
      reason: input.reason,
      makerId: actor.id,
      idempotencyKey: `stock-adjust:${randomUUID()}`,
    });
    return { approvalRequestId: request.id, sku: sku.sku, status: 'PENDING' as const };
  });
}

/** Approval effect. The checker must hold inventory.adjust too (defence in depth). */
export async function applyStockAdjustmentInTx(tx: Tx, req: ApprovalRequest, checker: CurrentUser): Promise<string> {
  if (!checker.permissions.has(PERMISSIONS.INVENTORY_ADJUST)) throw errors.forbidden();
  const payload = req.payload as unknown as Payload;
  // Import-originated change: refuse if a newer import has already set a later source timestamp for this SKU.
  if (payload.sourceTimestamp) {
    await lockBalances(tx, [req.subjectId]);
    const current = await tx.inventoryBalance.findUnique({ where: { skuId: req.subjectId }, select: { sourceTimestamp: true } });
    if (current?.sourceTimestamp && current.sourceTimestamp.getTime() > new Date(payload.sourceTimestamp).getTime()) {
      throw errors.conflict('A newer import has already set this SKU. Reject this older request.');
    }
  }
  const result = await adjustPhysical(tx, {
    skuId: req.subjectId,
    mode: payload.mode,
    value: payload.value,
    reason: payload.reason,
    actorId: checker.id,
    makerId: req.makerId,
    approvalRequestId: req.id,
  });
  // Stock increased: offer it to waiting backorders in the same transaction (no-op when none are waiting).
  if (result.after > result.before) await allocateBackorders(null, req.subjectId, tx);
  return result.adjustmentId;
}

export async function getStockAdjustments(skuId: string, take = 50) {
  return db.stockAdjustment.findMany({ where: { skuId }, orderBy: { createdAt: 'desc' }, take, include: { approvalRequest: { select: { id: true, status: true } } } });
}

/** Same as requestStockAdjustment, for callers that already hold a transaction (for example the product import). */
export async function createStockAdjustRequestInTx(
  tx: Tx,
  input: { skuId: string; mode: 'SET' | 'DELTA'; value: number; reason: string; makerId: string; idempotencyKey: string; sourceTimestamp?: Date | null },
) {
  const balances = await lockBalances(tx, [input.skuId]);
  const b = balances.get(input.skuId)!;
  const payload: Payload = {
    mode: input.mode,
    value: input.value,
    reason: input.reason,
    physicalAtRequest: b.physicalOnHand,
    reservedAtRequest: b.reservedQty,
    sourceTimestamp: input.sourceTimestamp ? input.sourceTimestamp.toISOString() : null,
  };
  return createApprovalRequestInTx(tx, {
    kind: 'STOCK_ADJUST',
    subjectType: 'sku',
    subjectId: input.skuId,
    payload: { ...payload } as unknown as import('@prisma/client').Prisma.InputJsonValue,
    reason: input.reason,
    makerId: input.makerId,
    idempotencyKey: input.idempotencyKey,
  });
}
