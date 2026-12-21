import 'server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { createApprovalRequestInTx } from '@/modules/sales/approvals';

/**
 * Purchase requests (PR): an internal need for stock. Lifecycle:
 *   DRAFT → PENDING_APPROVAL (maker submits, ApprovalRequest kind PURCHASE_REQUEST)
 *   → APPROVED (a different holder of purchase.approve decides) or back to DRAFT when rejected
 *   → CONVERTED (an RFQ is created from it) or CANCELLED (draft or approved, before conversion).
 * A request never creates stock movements or financial records by itself.
 */

const decimalFree = z.number().int().min(1).max(100_000);

export const prLineSchema = z.object({
  skuCode: z.string().trim().min(1).max(64),
  qty: decimalFree,
  note: z.string().trim().max(255).nullable().optional(),
});

export const prCreateSchema = z.object({
  note: z.string().trim().max(500).nullable().optional(),
  lines: z.array(prLineSchema).min(1).max(200),
});

export type PrCreateInput = z.infer<typeof prCreateSchema>;

function requirePerm(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

function newCode(prefix: string) {
  return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

/** Resolves SKU codes, refuses unknown and duplicate codes, and returns the lines with SKU ids. */
export async function resolveSkuLines(tx: Tx, lines: Array<{ skuCode: string }>) {
  const codes = lines.map((l) => l.skuCode.trim().toUpperCase());
  if (new Set(codes).size !== codes.length) throw errors.validation('Each SKU can appear only once');
  const skus = await tx.sku.findMany({ where: { sku: { in: codes }, deletedAt: null }, select: { id: true, sku: true } });
  const missing = codes.filter((c) => !skus.some((s) => s.sku === c));
  if (missing.length) throw errors.validation(`Unknown SKU: ${missing.join(', ')}`);
  const idBy = new Map(skus.map((s) => [s.sku, s.id]));
  return codes.map((code) => idBy.get(code)!);
}

export async function createPurchaseRequestInTx(tx: Tx, actor: CurrentUser, input: PrCreateInput, ip: string | null) {
  const skuIds = await resolveSkuLines(tx, input.lines);
  const pr = await tx.purchaseRequest.create({
    data: {
      code: newCode('PR'),
      status: 'DRAFT',
      note: input.note ?? null,
      requestedById: actor.id,
      lines: {
        create: input.lines.map((l, i) => ({ lineNo: i + 1, skuId: skuIds[i]!, qty: l.qty, note: l.note ?? null })),
      },
    },
  });
  await writeAudit(tx, { actorId: actor.id, action: 'purchase_request.create', entityType: 'purchase_request', entityId: pr.id, after: { code: pr.code, lines: input.lines.length }, ip });
  return pr;
}

export async function createPurchaseRequest(actor: CurrentUser, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = prCreateSchema.parse(raw);
  return db.$transaction((tx) => createPurchaseRequestInTx(tx, actor, input, ip));
}

async function loadPr(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "purchase_requests" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const pr = await tx.purchaseRequest.findUnique({ where: { id } });
  if (!pr) throw errors.notFound('Purchase request not found');
  return pr;
}

/** Maker submits for approval. The version in the key makes each submission cycle unique and replay-safe. */
export async function submitPurchaseRequest(actor: CurrentUser, id: string, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  return db.$transaction(async (tx) => {
    const pr = await loadPr(tx, id);
    if (pr.status !== 'DRAFT') throw errors.conflict('Only draft purchase requests can be submitted');
    const count = await tx.purchaseRequestLine.count({ where: { requestId: id } });
    if (count === 0) throw errors.validation('A purchase request needs at least one line');
    const updated = await tx.purchaseRequest.update({ where: { id }, data: { status: 'PENDING_APPROVAL', version: { increment: 1 } } });
    await createApprovalRequestInTx(tx, {
      kind: 'PURCHASE_REQUEST',
      subjectType: 'purchase_request',
      subjectId: id,
      payload: { code: pr.code, lines: count, note: pr.note ?? '' } satisfies Prisma.InputJsonValue,
      reason: pr.note ?? `Purchase request ${pr.code}`,
      makerId: actor.id,
      idempotencyKey: `pr-submit:${id}:v${pr.version + 1}`,
    });
    await writeAudit(tx, { actorId: actor.id, action: 'purchase_request.submit', entityType: 'purchase_request', entityId: id, ip });
    return updated;
  });
}

/** Approval effect (called by decideApproval inside its transaction). The checker's own permission is re-checked. */
export async function applyPurchaseRequestInTx(tx: Tx, subjectId: string, checkerId: string, actorPermissions: ReadonlySet<string>) {
  if (!actorPermissions.has(PERMISSIONS.PURCHASE_APPROVE)) throw errors.forbidden();
  const pr = await loadPr(tx, subjectId);
  if (pr.status !== 'PENDING_APPROVAL') throw errors.conflict('This purchase request is not waiting for approval');
  await tx.purchaseRequest.update({
    where: { id: subjectId },
    data: { status: 'APPROVED', approvedById: checkerId, approvedAt: new Date(), version: { increment: 1 } },
  });
  return subjectId;
}

export async function rejectPurchaseRequestInTx(tx: Tx, subjectId: string) {
  const pr = await loadPr(tx, subjectId);
  if (pr.status !== 'PENDING_APPROVAL') throw errors.conflict('This purchase request is not waiting for approval');
  // Returns to DRAFT so the requester can revise and resubmit. The reason is kept on the approval record.
  await tx.purchaseRequest.update({ where: { id: subjectId }, data: { status: 'DRAFT', version: { increment: 1 } } });
}

export async function cancelPurchaseRequest(actor: CurrentUser, id: string, reason: string, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  if (reason.trim().length < 3) throw errors.validation('A cancellation reason is required');
  return db.$transaction(async (tx) => {
    const pr = await loadPr(tx, id);
    if (pr.status !== 'DRAFT' && pr.status !== 'APPROVED') throw errors.conflict('Only draft or approved requests that are not yet converted can be cancelled');
    const rfqs = await tx.rfq.count({ where: { purchaseRequestId: id, status: { not: 'CANCELLED' } } });
    if (rfqs > 0) throw errors.conflict('Cancel the linked RFQ first');
    const updated = await tx.purchaseRequest.update({ where: { id }, data: { status: 'CANCELLED', decisionReason: reason, version: { increment: 1 } } });
    await writeAudit(tx, { actorId: actor.id, action: 'purchase_request.cancel', entityType: 'purchase_request', entityId: id, reason, ip });
    return updated;
  });
}

export async function getPurchaseRequest(actor: CurrentUser, id: string) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const pr = await db.purchaseRequest.findUnique({
    where: { id },
    include: { lines: { orderBy: { lineNo: 'asc' }, include: { sku: { select: { sku: true, nameEn: true } } } }, rfqs: { select: { id: true, code: true, status: true } } },
  });
  if (!pr) throw errors.notFound('Purchase request not found');
  return pr;
}

export async function listPurchaseRequests(actor: CurrentUser, params: { page: number; pageSize: number }) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const [rows, total] = await Promise.all([
    db.purchaseRequest.findMany({ orderBy: { createdAt: 'desc' }, skip: (params.page - 1) * params.pageSize, take: params.pageSize, include: { _count: { select: { lines: true } } } }),
    db.purchaseRequest.count(),
  ]);
  return { rows, total };
}
