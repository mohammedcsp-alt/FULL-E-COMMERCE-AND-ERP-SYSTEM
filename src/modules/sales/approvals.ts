import 'server-only';
import type { ApprovalKind, ApprovalRequest, Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { postCreditNoteInTx, rejectCreditNoteInTx } from './credit-notes';
import { rejectPaymentReversalInTx, reversePaymentInTx } from './payments';
import { applyFeePaymentRequestInTx, applyFinancialAdjustmentRequestInTx } from '@/modules/accounting/service';
import { applyDiscountOverrideInTx } from './discounts';
import { applyStockCountInTx, rejectStockCountInTx } from '@/modules/inventory/counts';
import { applyStockAdjustmentInTx } from '@/modules/inventory/stock-adjust';
import { applySupplierPaymentInTx, rejectSupplierPaymentInTx } from '@/modules/purchasing/payables';
import { applyPurchaseRequestInTx, rejectPurchaseRequestInTx } from '@/modules/purchasing/requests';
import { applyPurchaseReturnInTx, rejectPurchaseReturnInTx } from '@/modules/purchasing/returns';

/**
 * Maker–checker (V3.4 D-SAL-10). Server-side rules:
 * - Only a holder of `approval.decide` can decide.
 * - The maker can never decide their own request (checked inside the locked transaction, not only in the UI).
 * - Approval and its financial/document effect are one transaction: if the effect fails, the request stays PENDING.
 * - A request is decided once: the row is locked (SELECT … FOR UPDATE) before its status is read.
 * - Each effect re-checks the checker's own permission for the operation it performs (defence in depth).
 *
 * Enabled kinds: CREDIT_NOTE_POST, PAYMENT_REVERSAL, FINANCIAL_ADJUSTMENT (create and reverse), COURIER_SETTLEMENT
 * (courier fee payment), DISCOUNT_OVERRIDE, STOCK_COUNT_ADJUST (stock count variances, applied as deltas). INVOICE_VOID is refused by design (see SALES_MAKER_CHECKER.md).
 */

type Effect = {
  /** Applies the approved change inside the same transaction. Returns a reference to the resulting record. */
  apply: (tx: Tx, req: ApprovalRequest, actor: CurrentUser) => Promise<string>;
  /** Applied when the request is rejected, so the subject returns to an editable state. */
  reject: (tx: Tx, req: ApprovalRequest, actor: CurrentUser) => Promise<void>;
};

const noopReject = async () => {};

const EFFECTS: Partial<Record<ApprovalKind, Effect>> = {
  CREDIT_NOTE_POST: {
    apply: (tx, req, actor) => postCreditNoteInTx(tx, req.subjectId, actor.id),
    reject: (tx, req) => rejectCreditNoteInTx(tx, req.subjectId),
  },
  PAYMENT_REVERSAL: {
    apply: (tx, req, actor) => reversePaymentInTx(tx, req.subjectId, actor.id),
    reject: (tx, req) => rejectPaymentReversalInTx(tx, req.subjectId),
  },
  // The adjustment row is created only on approval (the schema has no pending state for it). Rejection leaves no row.
  FINANCIAL_ADJUSTMENT: {
    apply: (tx, req, actor) => applyFinancialAdjustmentRequestInTx(tx, req, actor),
    reject: noopReject,
  },
  // Courier fee payment (money out to a courier). Rejection leaves no row.
  COURIER_SETTLEMENT: {
    apply: (tx, req, actor) => applyFeePaymentRequestInTx(tx, req, actor),
    reject: noopReject,
  },
  DISCOUNT_OVERRIDE: {
    apply: (tx, req, actor) => applyDiscountOverrideInTx(tx, req, actor),
    reject: noopReject,
  },
  // Supplier payment: created only on approval; a different purchase.approve holder decides.
  SUPPLIER_PAYMENT: {
    apply: (tx, req, actor) => applySupplierPaymentInTx(tx, req, actor),
    reject: (tx, req) => rejectSupplierPaymentInTx(tx, req),
  },
  // Purchase request: approval changes only the request status. It does not create stock or financial records.
  PURCHASE_REQUEST: {
    apply: (tx, req, actor) => applyPurchaseRequestInTx(tx, req.subjectId, actor.id, actor.permissions),
    reject: (tx, req) => rejectPurchaseRequestInTx(tx, req.subjectId),
  },
  // Purchase return: approval removes stock at the moving average, keeps the average, and issues the credit note.
  PURCHASE_RETURN: {
    apply: (tx, req, actor) => applyPurchaseReturnInTx(tx, req.subjectId, actor.id, actor.permissions),
    reject: (tx, req, actor) => rejectPurchaseReturnInTx(tx, req.subjectId, actor.id),
  },
  STOCK_COUNT_ADJUST: {
    apply: (tx, req, actor) => applyStockCountInTx(tx, req, actor),
    reject: (tx, req) => rejectStockCountInTx(tx, req),
  },
  // Manual stock adjustment (any value or quantity). Nothing moves until a different inventory.adjust holder approves.
  STOCK_ADJUST: {
    apply: (tx, req, actor) => applyStockAdjustmentInTx(tx, req, actor),
    reject: noopReject,
  },
  // Invoices are never cancelled or edited (D-SAL-05). Corrections go through credit notes. Approval is refused.
  INVOICE_VOID: {
    apply: async () => {
      throw errors.validation('Invoice void is disabled: invoices are never cancelled. Use a credit note for corrections.');
    },
    reject: noopReject,
  },
};

export async function createApprovalRequestInTx(
  tx: Tx,
  input: { kind: ApprovalKind; subjectType: string; subjectId: string; payload: Prisma.InputJsonValue; reason: string; makerId: string; idempotencyKey: string },
) {
  const req = await tx.approvalRequest.create({
    data: {
      kind: input.kind,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      payload: input.payload,
      reason: input.reason,
      makerId: input.makerId,
      idempotencyKey: input.idempotencyKey,
    },
  });
  await writeAudit(tx, { actorId: input.makerId, action: 'approval.requested', entityType: 'approval_request', entityId: req.id, after: { kind: input.kind, subjectType: input.subjectType, subjectId: input.subjectId } });
  return req;
}

export async function decideApproval(actor: CurrentUser, input: { requestId: string; approve: boolean; reason: string }) {
  if (!actor.permissions.has(PERMISSIONS.APPROVAL_DECIDE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "approval_requests" WHERE "id" = ${input.requestId}::uuid FOR UPDATE`;
    const req = await tx.approvalRequest.findUnique({ where: { id: input.requestId } });
    if (!req) throw errors.notFound('Approval request not found');
    if (req.status !== 'PENDING') throw errors.conflict('This request has already been decided');
    if (req.makerId === actor.id) throw errors.forbidden('The maker cannot decide their own request');
    const effect = EFFECTS[req.kind];
    if (!effect) throw errors.conflict('This approval type is not enabled for decisions yet');
    const now = new Date();
    if (!input.approve) {
      await effect.reject(tx, req, actor);
      await tx.approvalRequest.update({ where: { id: req.id }, data: { status: 'REJECTED', checkerId: actor.id, decisionReason: input.reason, decidedAt: now } });
      await writeAudit(tx, { actorId: actor.id, action: 'approval.rejected', entityType: 'approval_request', entityId: req.id, after: { kind: req.kind, subjectId: req.subjectId, makerId: req.makerId, checkerId: actor.id }, reason: input.reason });
      return { status: 'REJECTED' as const, resultRef: null };
    }
    const resultRef = await effect.apply(tx, req, actor);
    await tx.approvalRequest.update({ where: { id: req.id }, data: { status: 'APPROVED', checkerId: actor.id, decisionReason: input.reason, resultRef, decidedAt: now } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'approval.approved',
      entityType: 'approval_request',
      entityId: req.id,
      after: { kind: req.kind, subjectId: req.subjectId, makerId: req.makerId, checkerId: actor.id, resultRef },
      reason: input.reason,
    });
    return { status: 'APPROVED' as const, resultRef };
  });
}

type NamedUser = { fullNameEn: string | null; fullNameAr: string | null };
function displayName(u: NamedUser) {
  return u.fullNameEn ?? u.fullNameAr ?? null;
}

export async function countPendingApprovals(kind?: ApprovalKind) {
  return db.approvalRequest.count({ where: { status: 'PENDING', ...(kind ? { kind } : {}) } });
}

/** Pending requests for the approver's queue (newest first). The maker's own requests are included but cannot be decided by them. */
export async function listPendingApprovals(input: { kind?: ApprovalKind; page: number; pageSize: number }) {
  const where: Prisma.ApprovalRequestWhereInput = { status: 'PENDING', ...(input.kind ? { kind: input.kind } : {}) };
  const [rows, total] = await Promise.all([
    db.approvalRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { maker: { select: { id: true, fullNameEn: true, fullNameAr: true } } },
    }),
    db.approvalRequest.count({ where }),
  ]);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      reason: r.reason,
      makerId: r.makerId,
      makerName: displayName(r.maker),
      createdAt: r.createdAt,
    })),
  };
}

/** Detail for one request. Payload is shown as stored (amounts are whole IQD strings). */
export async function getApprovalRequest(id: string) {
  const r = await db.approvalRequest.findUnique({
    where: { id },
    include: { maker: { select: { id: true, fullNameEn: true, fullNameAr: true } }, checker: { select: { id: true, fullNameEn: true, fullNameAr: true } } },
  });
  if (!r) throw errors.notFound('Approval request not found');
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    payload: r.payload,
    reason: r.reason,
    makerId: r.makerId,
    makerName: displayName(r.maker),
    checkerId: r.checkerId,
    checkerName: r.checker ? displayName(r.checker) : null,
    decisionReason: r.decisionReason,
    resultRef: r.resultRef,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt,
  };
}
