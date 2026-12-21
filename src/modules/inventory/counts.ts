import 'server-only';
import { randomBytes } from 'node:crypto';
import type { ApprovalRequest, Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { adjustPhysical, lockBalances } from './inventory';

/**
 * Stock count sessions (cycle counts).
 * - Opening snapshots the expected quantity of each selected SKU under a row lock.
 * - Lines are counted by someone other than the opener (independent counting).
 * - Closing requires every line counted. Any variance becomes one STOCK_COUNT_ADJUST maker-checker request.
 * - On approval each variance is applied as a DELTA (counted - expected snapshot) through adjustPhysical, so sales
 *   and receipts that happened during the count are kept, and the existing non-negative and reserved-stock rules apply.
 * - Rejection leaves the physical stock unchanged; the session stays CLOSED with the variance unapplied.
 */

export const MAX_COUNT_SKUS = 500;
export const MAX_COUNTED_QTY = 10_000_000;

function newCode(now = new Date()): string {
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `SC-${ymd}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

function requirePermission(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

function normalizeSkuCode(raw: string) {
  return raw.trim().toUpperCase();
}

/** Parses "CODE,QTY" (or whitespace/tab separated) lines. Blank lines are skipped; duplicates are refused. */
export function parseCountText(text: string): Array<{ skuCode: string; countedQty: number }> {
  const rows: Array<{ skuCode: string; countedQty: number }> = [];
  const seen = new Set<string>();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[,\t ]+/);
    if (parts.length !== 2) throw errors.validation(`Line ${index + 1}: use "SKU,COUNTED_QUANTITY"`);
    const skuCode = normalizeSkuCode(parts[0]!);
    const qty = Number(parts[1]);
    if (!Number.isInteger(qty) || qty < 0 || qty > MAX_COUNTED_QTY) {
      throw errors.validation(`Line ${index + 1}: counted quantity must be a whole number from 0 to ${MAX_COUNTED_QTY}`);
    }
    if (seen.has(skuCode)) throw errors.validation(`Line ${index + 1}: ${skuCode} appears more than once`);
    seen.add(skuCode);
    rows.push({ skuCode, countedQty: qty });
  }
  if (rows.length === 0) throw errors.validation('Enter at least one counted line');
  return rows;
}

export async function openStockCount(actor: CurrentUser, input: { skuCodes: string[]; note?: string | null }, ip: string | null) {
  requirePermission(actor, PERMISSIONS.INVENTORY_COUNT_MANAGE);
  const codes = [...new Set(input.skuCodes.map(normalizeSkuCode).filter(Boolean))];
  if (codes.length === 0) throw errors.validation('Select at least one SKU to count');
  if (codes.length > MAX_COUNT_SKUS) throw errors.validation(`A count session can hold at most ${MAX_COUNT_SKUS} SKUs`);

  return db.$transaction(async (tx) => {
    const skus = await tx.sku.findMany({ where: { sku: { in: codes }, deletedAt: null }, select: { id: true, sku: true } });
    const missing = codes.filter((c) => !skus.some((s) => s.sku === c));
    if (missing.length > 0) throw errors.validation(`Unknown SKU: ${missing.join(', ')}`);
    const balances = await lockBalances(tx, skus.map((s) => s.id));
    const count = await tx.stockCount.create({
      data: {
        code: newCode(),
        note: input.note ?? null,
        openedById: actor.id,
        lines: {
          create: skus.map((s) => ({ skuId: s.id, expectedQty: balances.get(s.id)?.physicalOnHand ?? 0 })),
        },
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'stock_count.open',
      entityType: 'stock_count',
      entityId: count.id,
      after: { code: count.code, skus: codes.length },
      ip,
    });
    return count;
  });
}

export async function recordCounts(actor: CurrentUser, countId: string, rows: Array<{ skuCode: string; countedQty: number }>, ip: string | null) {
  requirePermission(actor, PERMISSIONS.INVENTORY_COUNT);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "stock_counts" WHERE "id" = ${countId}::uuid FOR UPDATE`;
    const count = await tx.stockCount.findUnique({ where: { id: countId }, include: { lines: { include: { sku: { select: { sku: true } } } } } });
    if (!count) throw errors.notFound('Stock count not found');
    if (count.status !== 'OPEN') throw errors.conflict('This count is closed and cannot be changed');
    if (count.openedById === actor.id) throw errors.forbidden('The person who opened the count cannot count it (independent counting)');
    const byCode = new Map(count.lines.map((l) => [l.sku.sku, l]));
    const unknown = rows.filter((r) => !byCode.has(normalizeSkuCode(r.skuCode))).map((r) => r.skuCode);
    if (unknown.length > 0) throw errors.validation(`Not part of this count: ${unknown.join(', ')}`);
    const now = new Date();
    for (const r of rows) {
      const line = byCode.get(normalizeSkuCode(r.skuCode))!;
      await tx.stockCountLine.update({ where: { id: line.id }, data: { countedQty: r.countedQty, countedById: actor.id, countedAt: now } });
    }
    await writeAudit(tx, { actorId: actor.id, action: 'stock_count.record', entityType: 'stock_count', entityId: countId, after: { lines: rows.length }, ip });
    return { recorded: rows.length };
  });
}

/** Closes the session. Every line must be counted. Variances go to a single maker-checker request. */
export async function closeStockCount(actor: CurrentUser, countId: string, ip: string | null) {
  requirePermission(actor, PERMISSIONS.INVENTORY_COUNT_MANAGE);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "stock_counts" WHERE "id" = ${countId}::uuid FOR UPDATE`;
    const count = await tx.stockCount.findUnique({ where: { id: countId }, include: { lines: { include: { sku: { select: { sku: true } } } } } });
    if (!count) throw errors.notFound('Stock count not found');
    if (count.status !== 'OPEN') throw errors.conflict('This count is already closed');
    const uncounted = count.lines.filter((l) => l.countedQty === null).map((l) => l.sku.sku);
    if (uncounted.length > 0) throw errors.conflict(`Count every line before closing. Not yet counted: ${uncounted.join(', ')}`);

    const variances = count.lines
      .filter((l) => l.countedQty !== null && l.countedQty !== l.expectedQty)
      .map((l) => ({ lineId: l.id, skuId: l.skuId, sku: l.sku.sku, expectedQty: l.expectedQty, countedQty: l.countedQty!, delta: l.countedQty! - l.expectedQty }));

    const now = new Date();
    if (variances.length === 0) {
      await tx.stockCount.update({ where: { id: countId }, data: { status: 'CLOSED', closedById: actor.id, closedAt: now } });
      await writeAudit(tx, { actorId: actor.id, action: 'stock_count.close', entityType: 'stock_count', entityId: countId, after: { variances: 0 }, ip });
      return { status: 'CLOSED' as const, approvalRequestId: null, variances: 0 };
    }

    const request = await tx.approvalRequest.create({
      data: {
        kind: 'STOCK_COUNT_ADJUST',
        subjectType: 'stock_count',
        subjectId: countId,
        payload: { code: count.code, variances } as unknown as Prisma.InputJsonValue,
        reason: `Stock count ${count.code}: ${variances.length} variance line(s)`,
        makerId: actor.id,
        idempotencyKey: `stock-count-close:${countId}`,
      },
    });
    await tx.stockCount.update({ where: { id: countId }, data: { status: 'CLOSED', closedById: actor.id, closedAt: now, approvalRequestId: request.id } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'stock_count.close',
      entityType: 'stock_count',
      entityId: countId,
      after: { variances: variances.length, approvalRequestId: request.id },
      ip,
    });
    await writeAudit(tx, { actorId: actor.id, action: 'approval.requested', entityType: 'approval_request', entityId: request.id, after: { kind: 'STOCK_COUNT_ADJUST', subjectId: countId } });
    return { status: 'CLOSED' as const, approvalRequestId: request.id, variances: variances.length };
  });
}

type VariancePayload = { code: string; variances: Array<{ lineId: string; skuId: string; delta: number }> };

/** Approved effect (called from the approval service inside the decision transaction). */
export async function applyStockCountInTx(tx: Tx, req: ApprovalRequest, actor: CurrentUser): Promise<string> {
  // Defence in depth: the checker must also be allowed to change stock, not only to decide approvals.
  requirePermission(actor, PERMISSIONS.INVENTORY_ADJUST);
  const count = await tx.stockCount.findUnique({ where: { id: req.subjectId }, select: { id: true, code: true, approvalRequestId: true, status: true, openedById: true, closedById: true } });
  if (!count || count.approvalRequestId !== req.id || count.status !== 'CLOSED') throw errors.conflict('Stock count does not match this approval');
  const payload = req.payload as unknown as VariancePayload;
  for (const v of payload.variances) {
    const line = await tx.stockCountLine.findUnique({ where: { id: v.lineId } });
    if (!line || line.adjustedAt) continue;
    await adjustPhysical(tx, {
      skuId: v.skuId,
      mode: 'DELTA',
      value: v.delta,
      reason: `Stock count ${count.code}`,
      actorId: actor.id,
      makerId: count.closedById ?? count.openedById,
      approvalRequestId: req.id,
    });
    await tx.stockCountLine.update({ where: { id: line.id }, data: { adjustedAt: new Date() } });
  }
  return count.code;
}

/** Rejected variances are not applied. The count stays CLOSED for audit; a new session is needed to recount. */
export async function rejectStockCountInTx(_tx: Tx, _req: ApprovalRequest): Promise<void> {
  return;
}

export async function getStockCount(countId: string) {
  return db.stockCount.findUnique({
    where: { id: countId },
    include: {
      opener: { select: { fullNameEn: true, phone: true } },
      lines: { include: { sku: { select: { sku: true, nameEn: true } }, counter: { select: { fullNameEn: true, phone: true } } }, orderBy: { sku: { sku: 'asc' } } },
    },
  });
}

export async function listStockCounts(params: { status?: 'OPEN' | 'CLOSED'; page: number; pageSize: number }) {
  const where = params.status ? { status: params.status } : {};
  const [rows, total] = await Promise.all([
    db.stockCount.findMany({ where, orderBy: { openedAt: 'desc' }, skip: (params.page - 1) * params.pageSize, take: params.pageSize, include: { _count: { select: { lines: true } } } }),
    db.stockCount.count({ where }),
  ]);
  return { rows, total };
}
