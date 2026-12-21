import 'server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { createPurchaseOrderInTx, poCreateSchema, type PoCreateInput } from './orders';
import { resolveSkuLines } from './requests';
import { SUPPLIER_CURRENCIES } from './suppliers';

/**
 * Requests for quotation (RFQ).
 * - Created from an approved purchase request or directly. Invited suppliers must be active.
 * - Each supplier records at most one quote per RFQ line. Quotes are immutable: a changed price needs a new RFQ.
 * - Awarding picks one invited supplier that quoted every line in one currency. It creates a DRAFT purchase order
 *   in the same transaction, using the quoted prices, so the order then follows the normal approval and receiving rules.
 * - The RFQ row is locked, so two concurrent awards cannot both create an order.
 */

const decimal4 = z.string().trim().regex(/^\d+(\.\d{1,4})?$/, 'Enter a non-negative price');

export const rfqCreateSchema = z.object({
  note: z.string().trim().max(500).nullable().optional(),
  dueDate: z.coerce.date().nullable().optional(),
  supplierIds: z.array(z.string().uuid()).min(1).max(50),
  lines: z.array(z.object({ skuCode: z.string().trim().min(1).max(64), qty: z.number().int().min(1).max(100_000) })).min(1).max(200),
});

export const rfqQuoteSchema = z.object({
  supplierId: z.string().uuid(),
  currency: z.enum(SUPPLIER_CURRENCIES),
  quotes: z
    .array(z.object({ lineNo: z.number().int().min(1), unitPrice: decimal4, leadTimeDays: z.number().int().min(0).max(365).default(0) }))
    .min(1)
    .max(200),
});

export const rfqAwardSchema = z.object({
  supplierId: z.string().uuid(),
  fxRateToIqd: z.string().trim().regex(/^\d+(\.\d{1,6})?$/, 'Enter an exchange rate'),
  orderDate: z.coerce.date(),
  expectedDate: z.coerce.date().nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

function requirePerm(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

function newCode(prefix: string) {
  return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

async function loadRfq(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "rfqs" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const rfq = await tx.rfq.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: 'asc' }, include: { sku: { select: { sku: true } } } }, invitees: true } });
  if (!rfq) throw errors.notFound('RFQ not found');
  return rfq;
}

export async function createRfqInTx(
  tx: Tx,
  actor: CurrentUser,
  input: z.infer<typeof rfqCreateSchema>,
  ref: { purchaseRequestId?: string | null },
  ip: string | null,
) {
  const suppliers = await tx.supplier.findMany({ where: { id: { in: input.supplierIds } }, select: { id: true, status: true } });
  if (suppliers.length !== new Set(input.supplierIds).size) throw errors.validation('One or more suppliers were not found');
  if (suppliers.some((s) => s.status !== 'ACTIVE')) throw errors.validation('Only active suppliers can be invited');
  const skuIds = await resolveSkuLines(tx, input.lines);
  const rfq = await tx.rfq.create({
    data: {
      code: newCode('RFQ'),
      status: 'OPEN',
      note: input.note ?? null,
      dueDate: input.dueDate ?? null,
      purchaseRequestId: ref.purchaseRequestId ?? null,
      createdById: actor.id,
      lines: { create: input.lines.map((l, i) => ({ lineNo: i + 1, skuId: skuIds[i]!, qty: l.qty })) },
      invitees: { create: input.supplierIds.map((supplierId) => ({ supplierId })) },
    },
  });
  await writeAudit(tx, { actorId: actor.id, action: 'rfq.create', entityType: 'rfq', entityId: rfq.id, after: { code: rfq.code, lines: input.lines.length, suppliers: input.supplierIds.length }, ip });
  return rfq;
}

export async function createRfq(actor: CurrentUser, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = rfqCreateSchema.parse(raw);
  return db.$transaction((tx) => createRfqInTx(tx, actor, input, {}, ip));
}

/** Converts an approved purchase request into an RFQ and marks the request CONVERTED (one RFQ per request). */
export async function convertPurchaseRequestToRfq(actor: CurrentUser, prId: string, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = rfqCreateSchema.omit({ lines: true }).parse(raw);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "purchase_requests" WHERE "id" = ${prId}::uuid FOR UPDATE`;
    const pr = await tx.purchaseRequest.findUnique({ where: { id: prId }, include: { lines: { orderBy: { lineNo: 'asc' }, include: { sku: { select: { sku: true } } } } } });
    if (!pr) throw errors.notFound('Purchase request not found');
    if (pr.status !== 'APPROVED') throw errors.conflict('Only approved purchase requests can be converted to an RFQ');
    const rfq = await createRfqInTx(
      tx,
      actor,
      { ...input, note: input.note ?? `From ${pr.code}`, supplierIds: input.supplierIds, lines: pr.lines.map((l) => ({ skuCode: l.sku.sku, qty: l.qty })) },
      { purchaseRequestId: pr.id },
      ip,
    );
    await tx.purchaseRequest.update({ where: { id: prId }, data: { status: 'CONVERTED', version: { increment: 1 } } });
    return rfq;
  });
}

/** Records one supplier's quotes. The supplier must have been invited, and each line can be quoted only once per supplier. */
export async function recordRfqQuote(actor: CurrentUser, rfqId: string, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = rfqQuoteSchema.parse(raw);
  const lineNos = input.quotes.map((q) => q.lineNo);
  if (new Set(lineNos).size !== lineNos.length) throw errors.validation('Each line can be quoted once per supplier');
  return db.$transaction(async (tx) => {
    const rfq = await loadRfq(tx, rfqId);
    if (rfq.status !== 'OPEN') throw errors.conflict('Quotes can only be recorded on an open RFQ');
    if (!rfq.invitees.some((i) => i.supplierId === input.supplierId)) throw errors.validation('This supplier was not invited to the RFQ');
    const existing = await tx.rfqQuote.count({ where: { supplierId: input.supplierId, rfqLine: { rfqId } } });
    if (existing > 0) throw errors.conflict('This supplier already quoted on this RFQ. Quotes are immutable; create a new RFQ to requote.');
    const byNo = new Map(rfq.lines.map((l) => [l.lineNo, l]));
    for (const q of input.quotes) {
      if (!byNo.has(q.lineNo)) throw errors.validation(`Unknown RFQ line ${q.lineNo}`);
    }
    await tx.rfqQuote.createMany({
      data: input.quotes.map((q) => ({
        rfqLineId: byNo.get(q.lineNo)!.id,
        supplierId: input.supplierId,
        currency: input.currency,
        unitPrice: q.unitPrice,
        leadTimeDays: q.leadTimeDays,
        createdById: actor.id,
      })),
    });
    await writeAudit(tx, { actorId: actor.id, action: 'rfq.quote', entityType: 'rfq', entityId: rfqId, after: { supplierId: input.supplierId, lines: input.quotes.length, currency: input.currency }, ip });
    return { recorded: input.quotes.length };
  });
}

/**
 * Awards the RFQ to one supplier that quoted every line in a single currency, and creates the draft PO in the same
 * transaction. Rejects if any line lacks a quote from that supplier.
 */
export async function awardRfq(actor: CurrentUser, rfqId: string, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = rfqAwardSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const rfq = await loadRfq(tx, rfqId);
    if (rfq.status !== 'OPEN') throw errors.conflict('Only open RFQs can be awarded');
    if (!rfq.invitees.some((i) => i.supplierId === input.supplierId)) throw errors.validation('This supplier was not invited to the RFQ');
    const quotes = await tx.rfqQuote.findMany({ where: { supplierId: input.supplierId, rfqLine: { rfqId } }, include: { rfqLine: true } });
    const byLine = new Map(quotes.map((q) => [q.rfqLineId, q]));
    const missing = rfq.lines.filter((l) => !byLine.has(l.id)).map((l) => l.lineNo);
    if (missing.length) throw errors.validation(`The supplier has not quoted line(s): ${missing.join(', ')}`);
    const currencies = new Set(quotes.map((q) => q.currency));
    if (currencies.size !== 1) throw errors.validation('All quotes from one supplier must use the same currency');
    const currency = [...currencies][0] as PoCreateInput['currency'];

    const poInput = poCreateSchema.parse({
      supplierId: input.supplierId,
      currency,
      fxRateToIqd: input.fxRateToIqd,
      orderDate: input.orderDate,
      expectedDate: input.expectedDate ?? null,
      note: input.note ?? `From ${rfq.code}`,
      lines: rfq.lines.map((l) => ({ skuCode: l.sku.sku, qtyOrdered: l.qty, unitCost: byLine.get(l.id)!.unitPrice.toFixed(4), discount: '0' })),
    });
    const po = await createPurchaseOrderInTx(tx, actor, poInput, ip);
    await tx.rfq.update({
      where: { id: rfqId },
      data: { status: 'AWARDED', awardedSupplierId: input.supplierId, awardedAt: new Date(), purchaseOrderId: po.id, version: { increment: 1 } },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'rfq.award', entityType: 'rfq', entityId: rfqId, after: { supplierId: input.supplierId, purchaseOrderId: po.id, poNumber: po.poNumber }, ip });
    return { rfqId, purchaseOrderId: po.id, poNumber: po.poNumber };
  });
}

export async function cancelRfq(actor: CurrentUser, rfqId: string, reason: string, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  if (reason.trim().length < 3) throw errors.validation('A cancellation reason is required');
  return db.$transaction(async (tx) => {
    const rfq = await loadRfq(tx, rfqId);
    if (rfq.status !== 'OPEN') throw errors.conflict('Only open RFQs can be cancelled');
    const updated = await tx.rfq.update({ where: { id: rfqId }, data: { status: 'CANCELLED', version: { increment: 1 } } });
    await writeAudit(tx, { actorId: actor.id, action: 'rfq.cancel', entityType: 'rfq', entityId: rfqId, reason, ip });
    return updated;
  });
}

export async function getRfq(actor: CurrentUser, id: string) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const rfq = await db.rfq.findUnique({
    where: { id },
    include: {
      lines: { orderBy: { lineNo: 'asc' }, include: { sku: { select: { sku: true, nameEn: true } }, quotes: { include: { supplier: { select: { id: true, nameEn: true } } } } } },
      invitees: { include: { supplier: { select: { id: true, nameEn: true } } } },
      purchaseOrder: { select: { id: true, poNumber: true, status: true } },
    },
  });
  if (!rfq) throw errors.notFound('RFQ not found');
  return rfq;
}

export async function listRfqs(actor: CurrentUser, params: { page: number; pageSize: number }) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const [rows, total] = await Promise.all([
    db.rfq.findMany({ orderBy: { createdAt: 'desc' }, skip: (params.page - 1) * params.pageSize, take: params.pageSize, include: { _count: { select: { lines: true, invitees: true } } } }),
    db.rfq.count(),
  ]);
  return { rows, total };
}
