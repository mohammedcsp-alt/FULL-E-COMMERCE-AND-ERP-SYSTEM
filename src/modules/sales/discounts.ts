import 'server-only';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import type { ApprovalRequest } from '@prisma/client';
import { createApprovalRequestInTx } from './approvals';

/**
 * Discount override (V3.4 D-SAL-10). Source of the limit: docs/v3.4-sales/SALES_IMPLEMENTATION_PLAN.md (V34-15: "Discounts >10%")
 * and the note in quotations.ts ("discounts above the 10% staff limit require maker–checker").
 *
 * Scope in this version: quotations have NO line-discount field yet (SALES_KNOWN_LIMITATIONS). What exists is:
 * - `requestDiscountOverride`: a maker asks for a discount above the limit on a quotation. Returns a PENDING approval.
 * - `assertDiscountAllowed`: the guard any future discount write must call. A discount above the limit is refused
 *   unless an APPROVED DISCOUNT_OVERRIDE for the same quotation covers that percentage.
 * - `applyDiscountOverrideInTx`: the checker's approval. It records the override on the audit trail; it does not change prices.
 */

export const DISCOUNT_LIMIT_PERCENT = 10;

export function requiresDiscountOverride(percent: number): boolean {
  return percent > DISCOUNT_LIMIT_PERCENT;
}

export async function requestDiscountOverride(actor: CurrentUser, input: { quotationId: string; percent: number; reason: string }) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  if (!Number.isInteger(input.percent) || input.percent < 1 || input.percent > 100) throw errors.validation('Discount must be a whole percentage from 1 to 100');
  if (!requiresDiscountOverride(input.percent)) throw errors.validation(`Discounts up to ${DISCOUNT_LIMIT_PERCENT}% do not need an override`);
  const reason = input.reason.trim();
  if (reason.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  const key = `discount-override:${input.quotationId}:${input.percent}`;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${input.quotationId}::uuid FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id: input.quotationId }, select: { id: true, status: true } });
    if (!q) throw errors.notFound('Quotation not found');
    if (q.status !== 'DRAFT' && q.status !== 'SENT') throw errors.conflict('Discount overrides apply only to a draft or sent quotation');
    const existing = await tx.approvalRequest.findUnique({ where: { idempotencyKey: key } });
    if (existing) return { approvalId: existing.id, status: existing.status, replayed: true };
    const req = await createApprovalRequestInTx(tx, {
      kind: 'DISCOUNT_OVERRIDE',
      subjectType: 'quotation',
      subjectId: q.id,
      payload: { percent: input.percent } as Prisma.InputJsonValue,
      reason,
      makerId: actor.id,
      idempotencyKey: key,
    });
    return { approvalId: req.id, status: req.status, replayed: false };
  });
}

/** Guard for any discount write. Throws unless the percentage is within the limit or an approved override covers it. */
export async function assertDiscountAllowed(tx: Tx, subjectId: string, percent: number, subjectType: 'quotation' | 'order' = 'quotation'): Promise<void> {
  if (!requiresDiscountOverride(percent)) return;
  const approved = await tx.approvalRequest.findMany({ where: { kind: 'DISCOUNT_OVERRIDE', subjectType, subjectId, status: 'APPROVED' }, select: { payload: true } });
  const covered = approved.some((a) => Number((a.payload as { percent?: number }).percent) >= percent);
  if (!covered) throw errors.validation(`A discount above ${DISCOUNT_LIMIT_PERCENT}% needs an approved DISCOUNT_OVERRIDE for this ${subjectType}`);
}

/** Called by the approval service inside the checker's transaction. */
export async function applyDiscountOverrideInTx(tx: Tx, req: ApprovalRequest, actor: CurrentUser): Promise<string> {
  if (!actor.permissions.has(PERMISSIONS.APPROVAL_DECIDE)) throw errors.forbidden();
  if (req.subjectType === 'order') {
    const o = await tx.order.findUnique({ where: { id: req.subjectId }, select: { id: true, status: true, archivedAt: true } });
    if (!o) throw errors.notFound('Sales order not found');
    if (o.status !== 'DRAFT' || o.archivedAt) throw errors.conflict('The sales order is no longer a draft, so this discount override cannot apply');
    const percent = Number((req.payload as { percent?: number }).percent);
    await writeAudit(tx, { actorId: actor.id, action: 'sales_order.discount_override.approved', entityType: 'order', entityId: o.id, after: { percent, makerId: req.makerId, checkerId: actor.id } });
    return o.id;
  }
  const q = await tx.quotation.findUnique({ where: { id: req.subjectId }, select: { id: true, status: true } });
  if (!q) throw errors.notFound('Quotation not found');
  if (q.status !== 'DRAFT' && q.status !== 'SENT') throw errors.conflict('The quotation is no longer open for a discount override');
  const percent = Number((req.payload as { percent?: number }).percent);
  await writeAudit(tx, { actorId: actor.id, action: 'quotation.discount_override.approved', entityType: 'quotation', entityId: q.id, after: { percent, makerId: req.makerId, checkerId: actor.id } });
  return q.id;
}
