import 'server-only';
import type { ApprovalKind, Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { postCreditNoteInTx, rejectCreditNoteInTx } from './credit-notes';
import { rejectPaymentReversalInTx, reversePaymentInTx } from './payments';

/**
 * Maker–checker (V3.4 D-SAL-10). Server-side rules:
 * - Only a holder of `approval.decide` can decide.
 * - The maker can never decide their own request (checked inside the locked transaction, not only in the UI).
 * - Approval and its financial/document effect are one transaction: if the effect fails, the request stays PENDING.
 * - A request is decided once: the row is locked (SELECT … FOR UPDATE) before its status is read.
 */

type Effect = {
  /** Applies the approved change inside the same transaction. Returns a reference to the resulting record. */
  apply: (tx: Tx, subjectId: string, actorId: string) => Promise<string>;
  /** Applied when the request is rejected, so the subject returns to an editable state. */
  reject: (tx: Tx, subjectId: string, actorId: string) => Promise<void>;
};

const EFFECTS: Partial<Record<ApprovalKind, Effect>> = {
  CREDIT_NOTE_POST: {
    apply: (tx, subjectId, actorId) => postCreditNoteInTx(tx, subjectId, actorId),
    reject: (tx, subjectId) => rejectCreditNoteInTx(tx, subjectId),
  },
  PAYMENT_REVERSAL: {
    apply: (tx, subjectId, actorId) => reversePaymentInTx(tx, subjectId, actorId),
    reject: (tx, subjectId) => rejectPaymentReversalInTx(tx, subjectId),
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
      await effect.reject(tx, req.subjectId, actor.id);
      await tx.approvalRequest.update({ where: { id: req.id }, data: { status: 'REJECTED', checkerId: actor.id, decisionReason: input.reason, decidedAt: now } });
      await writeAudit(tx, { actorId: actor.id, action: 'approval.rejected', entityType: 'approval_request', entityId: req.id, after: { kind: req.kind, subjectId: req.subjectId }, reason: input.reason });
      return { status: 'REJECTED' as const, resultRef: null };
    }
    const resultRef = await effect.apply(tx, req.subjectId, actor.id);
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

export async function countPendingApprovals(kind?: ApprovalKind) {
  return db.approvalRequest.count({ where: { status: 'PENDING', ...(kind ? { kind } : {}) } });
}
