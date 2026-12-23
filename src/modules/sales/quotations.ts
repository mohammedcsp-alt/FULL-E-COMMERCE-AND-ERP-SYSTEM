import 'server-only';
import { randomBytes } from 'node:crypto';
import { Prisma, type QuotationStatus } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { AppError, errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { getNumberSetting } from '@/lib/settings';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { resolveShippingFee, quoteHashOf } from '@/modules/commerce/quote';
import { insertOrderInTx, type OrderDraft } from '@/modules/commerce/checkout';
import { assertDiscountAllowed, DISCOUNT_LIMIT_PERCENT, requiresDiscountOverride } from '@/modules/sales/discounts';

/**
 * Quotations (SAL-03, D-SAL-02, Quotations module update).
 * - Prices are read from the customer's assigned price tier. Each line stores the tier price (listUnitPrice), the
 *   discount percentage and the resulting unitPrice, all as snapshots.
 * - Line discounts: 0–10% by staff. Above DISCOUNT_LIMIT_PERCENT the quotation needs an approved DISCOUNT_OVERRIDE
 *   (maker–checker) that covers the percentage. Discounts are rounded to whole dinars.
 * - A quotation never reserves or deducts stock and never posts money. Stock is shown as availability only.
 * - Conversion refuses to replace an agreed price: if any current tier price differs from the list price snapshot, it
 *   stops with PRICE_CHANGED and the sales user must duplicate the quotation to re-price it.
 * - Validity: 7 calendar days by default, changeable by quotation.manage (1–90 days). Expiry is applied lazily on every
 *   read and before any status change, so an expired quotation can never be accepted or converted.
 * - Drafts can be moved to the trash (archivedAt) and restored. Trash is a view, not a status.
 */

export const DEFAULT_VALIDITY_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;
/** Business day boundaries for date filters follow Asia/Baghdad (UTC+3), as used across the admin. */
const BAGHDAD_OFFSET = '+03:00';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type QuoteItemInput = { skuId: string; qty: number; discountPct?: number; note?: string | null };

export function newPublicId(): string {
  let out = '';
  for (const b of randomBytes(26)) out += CROCKFORD[b % 32];
  return out;
}

export async function expireDueQuotations(tx: Prisma.TransactionClient | typeof db = db) {
  await tx.quotation.updateMany({ where: { status: 'SENT', validUntil: { lt: new Date() } }, data: { status: 'EXPIRED' } });
}

async function activeCustomerLevel(tx: Tx, customerId: string) {
  const user = await tx.user.findUnique({ where: { id: customerId }, include: { customerProfile: { include: { priceLevel: true } } } });
  if (!user || user.userType !== 'CUSTOMER') throw errors.validation('Select a customer');
  if (user.status !== 'ACTIVE') throw errors.conflict('This customer account is not active');
  const level = user.customerProfile?.priceLevel;
  if (!level) throw errors.conflict('This customer has no price level assigned');
  return { user, level };
}

function cleanNote(note: string | null | undefined): string | null {
  const t = (note ?? '').trim();
  if (t.length > 300) throw errors.validation('A line note can be at most 300 characters');
  return t.length > 0 ? t : null;
}

/** Whole-dinar price after a whole-percentage discount. */
export function discountedUnitPrice(list: Prisma.Decimal, pct: number): Prisma.Decimal {
  return list.mul(100 - pct).div(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
}

async function nextQuotationNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('quotation_seq') AS n`;
  return `QT-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

/**
 * Builds priced lines from the customer's current tier. Quoting does not check stock: that happens at conversion.
 * quotationId is null when creating; a discount above the staff limit then cannot be accepted until the draft exists
 * and an override is approved.
 */
async function pricedLines(tx: Tx, levelId: string, items: QuoteItemInput[], quotationId: string | null) {
  if (items.length === 0) throw errors.validation('Add at least one product');
  const ids = new Set(items.map((i) => i.skuId));
  if (ids.size !== items.length) throw errors.validation('Each product may appear only once');
  const maxQty = await getNumberSetting(tx, 'order.maxQtyPerSku', 100);
  const lines = [];
  for (const item of items) {
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > maxQty) throw errors.validation(`Quantity must be a whole number from 1 to ${maxQty}`);
    const pct = item.discountPct ?? 0;
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw errors.validation('Discount must be a whole percentage from 0 to 100');
    if (pct > 0) {
      if (quotationId) await assertDiscountAllowed(tx, quotationId, pct);
      else if (requiresDiscountOverride(pct)) {
        throw errors.validation(`Discounts above ${DISCOUNT_LIMIT_PERCENT}% need an approved override. Save the draft first, then request it.`);
      }
    }
    const sku = await tx.sku.findUnique({
      where: { id: item.skuId },
      include: { quality: true, tierPrices: { where: { priceLevelId: levelId } } },
    });
    if (!sku || !sku.published || !sku.active || sku.deletedAt) throw errors.conflict('One of the products is not offered');
    const tp = sku.tierPrices[0];
    if (!tp) throw errors.conflict(`No price for ${sku.sku} at this customer's price level`);
    const listUnitPrice = new Prisma.Decimal(tp.amount);
    const unitPrice = discountedUnitPrice(listUnitPrice, pct);
    lines.push({
      skuId: sku.id,
      skuSnapshot: sku.sku,
      titleSnapshot: sku.nameEn || sku.nameAr,
      qty: item.qty,
      listUnitPrice,
      discountPct: pct,
      unitPrice,
      lineTotal: unitPrice.mul(item.qty),
      note: cleanNote(item.note),
      qualityCode: sku.quality?.code ?? null,
      nameAr: sku.nameAr,
      nameEn: sku.nameEn,
    });
  }
  const subtotal = lines.reduce((acc, l) => acc.add(l.lineTotal), new Prisma.Decimal(0));
  return { lines, subtotal };
}

/** Strips presentation-only fields before writing line rows. */
function lineRows(lines: Awaited<ReturnType<typeof pricedLines>>['lines']) {
  return lines.map(({ nameAr: _a, nameEn: _e, qualityCode: _q, ...l }) => l);
}

function validityOf(days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw errors.validation('Validity must be a whole number of days from 1 to 90');
  return days;
}

function issueDateOf(value: Date | string | null | undefined): Date {
  if (value === undefined || value === null || value === '') return new Date();
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw errors.validation('Issue date is not valid');
  return d;
}

export async function createQuotation(
  actor: CurrentUser,
  input: { customerId: string; items: QuoteItemInput[]; validityDays?: number; notes?: string | null; terms?: string | null; issueDate?: Date | string | null },
) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const { level } = await activeCustomerLevel(tx, input.customerId);
    const { lines, subtotal } = await pricedLines(tx, level.id, input.items, null);
    const q = await tx.quotation.create({
      data: {
        quotationNumber: await nextQuotationNumber(tx),
        publicId: newPublicId(),
        customerId: input.customerId,
        status: 'DRAFT',
        priceLevelCode: level.code,
        subtotal,
        issueDate: issueDateOf(input.issueDate),
        validityDays: validityOf(input.validityDays ?? DEFAULT_VALIDITY_DAYS),
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        createdById: actor.id,
        items: { create: lineRows(lines) },
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.create', entityType: 'quotation', entityId: q.id, after: { customerId: input.customerId, subtotal: subtotal.toFixed(0), lines: lines.length } });
    return q;
  });
}

/** Replaces the lines and terms of a DRAFT. A sent quotation's prices are never changed. */
export async function updateDraftQuotation(
  actor: CurrentUser,
  id: string,
  input: { items: QuoteItemInput[]; validityDays?: number; notes?: string | null; terms?: string | null; issueDate?: Date | string | null },
) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id } });
    if (!q) throw errors.notFound('Quotation not found');
    if (q.status !== 'DRAFT') throw errors.conflict('Only a draft quotation can be edited. Duplicate it to make changes.');
    const { level } = await activeCustomerLevel(tx, q.customerId);
    const { lines, subtotal } = await pricedLines(tx, level.id, input.items, id);
    await tx.quotationItem.deleteMany({ where: { quotationId: id } });
    const updated = await tx.quotation.update({
      where: { id },
      data: {
        subtotal,
        priceLevelCode: level.code,
        issueDate: input.issueDate === undefined ? q.issueDate : issueDateOf(input.issueDate),
        validityDays: validityOf(input.validityDays ?? q.validityDays),
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        version: { increment: 1 },
        items: { create: lineRows(lines) },
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.update', entityType: 'quotation', entityId: id, after: { subtotal: subtotal.toFixed(0), lines: lines.length } });
    return updated;
  });
}

/** Moves a DRAFT to the trash. Sent or accepted quotations stay in the active list and are cancelled instead. */
export async function archiveQuotation(actor: CurrentUser, id: string) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id } });
    if (!q) throw errors.notFound('Quotation not found');
    if (q.status !== 'DRAFT') throw errors.conflict('Only a draft can be moved to the trash. Cancel a sent quotation instead.');
    if (q.archivedAt) throw errors.conflict('This quotation is already in the trash');
    await tx.quotation.update({ where: { id }, data: { archivedAt: new Date() } });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.archive', entityType: 'quotation', entityId: id });
  });
}

export async function restoreQuotation(actor: CurrentUser, id: string) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id } });
    if (!q) throw errors.notFound('Quotation not found');
    if (!q.archivedAt) throw errors.conflict('This quotation is not in the trash');
    await tx.quotation.update({ where: { id }, data: { archivedAt: null } });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.restore', entityType: 'quotation', entityId: id });
  });
}

/** Internal timeline note. Notes never change prices or status. */
export async function addQuotationNote(actor: CurrentUser, id: string, body: string) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  const text = body.trim();
  if (text.length < 1 || text.length > 1000) throw errors.validation('A note must be 1 to 1000 characters');
  return db.$transaction(async (tx) => {
    const q = await tx.quotation.findUnique({ where: { id }, select: { id: true } });
    if (!q) throw errors.notFound('Quotation not found');
    const note = await tx.quotationNote.create({ data: { quotationId: id, authorId: actor.id, body: text } });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.note', entityType: 'quotation', entityId: id });
    return note;
  });
}

const ALLOWED: Record<'send' | 'accept' | 'reject' | 'cancel', { from: QuotationStatus[]; to: QuotationStatus }> = {
  send: { from: ['DRAFT'], to: 'SENT' },
  accept: { from: ['SENT'], to: 'ACCEPTED' },
  reject: { from: ['SENT'], to: 'REJECTED' },
  cancel: { from: ['DRAFT', 'SENT', 'ACCEPTED'], to: 'CANCELLED' },
};

export async function transitionQuotation(actor: CurrentUser, id: string, action: keyof typeof ALLOWED, input: { reason?: string | null; validityDays?: number }) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    await expireDueQuotations(tx);
    const q = await tx.quotation.findUnique({ where: { id } });
    if (!q) throw errors.notFound('Quotation not found');
    const rule = ALLOWED[action];
    if (!rule.from.includes(q.status)) throw errors.conflict(`A ${q.status.toLowerCase()} quotation cannot be ${action === 'send' ? 'sent' : action === 'accept' ? 'accepted' : action === 'reject' ? 'rejected' : 'cancelled'}`);
    if ((action === 'reject' || action === 'cancel') && (input.reason ?? '').trim().length < 3) throw errors.validation('Give a reason (at least 3 characters)');
    if (action === 'send' && q.archivedAt) throw errors.conflict('Restore the quotation from the trash before issuing it');
    const now = new Date();
    const data: Prisma.QuotationUpdateInput = { status: rule.to, version: { increment: 1 } };
    if (action === 'send') {
      if (q.subtotal.lte(0)) throw errors.validation('A quotation needs at least one line');
      data.sentAt = now;
      data.validUntil = new Date(now.getTime() + q.validityDays * DAY_MS);
    }
    if (action === 'accept' || action === 'reject') data.respondedAt = now;
    if (action === 'reject' || action === 'cancel') data.decisionNote = input.reason!.trim();
    const updated = await tx.quotation.update({ where: { id }, data });
    await writeAudit(tx, { actorId: actor.id, action: `quotation.${action}`, entityType: 'quotation', entityId: id, after: { from: q.status, to: rule.to }, reason: input.reason ?? null });
    return updated;
  });
}

/** Creates a new DRAFT from any quotation, re-priced at the customer's current tier. The original is kept unchanged. */
export async function duplicateQuotation(actor: CurrentUser, id: string) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const src = await tx.quotation.findUnique({ where: { id }, include: { items: true } });
    if (!src) throw errors.notFound('Quotation not found');
    const { level } = await activeCustomerLevel(tx, src.customerId);
    const { lines, subtotal } = await pricedLines(
      tx,
      level.id,
      src.items.map((i) => ({ skuId: i.skuId, qty: i.qty, discountPct: i.discountPct, note: i.note })),
      null,
    );
    const copy = await tx.quotation.create({
      data: {
        quotationNumber: await nextQuotationNumber(tx),
        publicId: newPublicId(),
        customerId: src.customerId,
        status: 'DRAFT',
        priceLevelCode: level.code,
        subtotal,
        validityDays: src.validityDays,
        notes: src.notes,
        terms: src.terms,
        duplicatedFromId: src.id,
        createdById: actor.id,
        items: { create: lineRows(lines) },
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.duplicate', entityType: 'quotation', entityId: copy.id, after: { from: src.id } });
    return copy;
  });
}

/**
 * Converts an ACCEPTED, unexpired quotation into a sales order. Runs in one transaction: the quotation row is locked,
 * prices and stock are revalidated, the order is inserted through the shared path (which reserves stock and fails
 * atomically on shortage), and the quotation becomes CONVERTED. A second conversion is refused.
 * The agreed (discounted) unit price is carried into the order; the check compares the current tier price with the
 * list price snapshot, so an approved discount never looks like a price change.
 */
export async function convertQuotation(actor: CurrentUser, id: string, input: { addressId: string; note?: string | null }) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_CONVERT)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id }, include: { items: { include: { sku: { include: { quality: true } } } } } });
    if (!q) throw errors.notFound('Quotation not found');
    if (q.status === 'CONVERTED') throw errors.conflict('This quotation has already been converted');
    if (q.status !== 'ACCEPTED') throw errors.conflict('Only an accepted quotation can be converted');
    if (!q.validUntil || q.validUntil.getTime() < Date.now()) throw errors.conflict('This quotation’s validity has ended. Duplicate it to issue a new price.');

    const { user, level } = await activeCustomerLevel(tx, q.customerId);
    if (level.code !== q.priceLevelCode) throw errors.priceChanged('The customer’s price level changed since the quotation was sent. Duplicate the quotation to re-price it.');

    // Revalidate every line against the current tier price and offer status. Never silently replace an agreed price.
    const changes: Array<{ sku: string; quoted: string; current: string | null }> = [];
    const priced: Array<{ skuId: string; sku: string; nameAr: string; nameEn: string; qualityCode: string | null; qty: number; unitPrice: Prisma.Decimal; lineTotal: Prisma.Decimal }> = [];
    for (const item of q.items) {
      const cur = await tx.sku.findUnique({ where: { id: item.skuId }, include: { tierPrices: { where: { priceLevelId: level.id } } } });
      if (!cur || !cur.published || !cur.active || cur.deletedAt) throw errors.conflict(`${item.skuSnapshot} is no longer offered. Duplicate the quotation to review it.`);
      const currentPrice = cur.tierPrices[0] ? new Prisma.Decimal(cur.tierPrices[0].amount) : null;
      if (currentPrice === null || !currentPrice.equals(item.listUnitPrice)) changes.push({ sku: item.skuSnapshot, quoted: item.listUnitPrice.toFixed(0), current: currentPrice?.toFixed(0) ?? null });
      priced.push({ skuId: item.skuId, sku: item.skuSnapshot, nameAr: cur.nameAr, nameEn: cur.nameEn, qualityCode: item.sku.quality?.code ?? null, qty: item.qty, unitPrice: item.unitPrice, lineTotal: item.lineTotal });
    }
    if (changes.length > 0) throw errors.priceChanged('Prices changed since the quotation was sent. Duplicate the quotation to re-price it.', { changes });

    const address = await tx.address.findFirst({ where: { id: input.addressId, customerId: q.customerId, deletedAt: null }, include: { governorate: true, area: true } });
    if (!address) throw errors.validation('Select a valid delivery address for this customer');
    const shippingFee = await resolveShippingFee(tx, address.governorateId, address.areaId);
    if (shippingFee === null) throw errors.shippingMissing('Shipping is not available to this address yet.', { governorateId: address.governorateId, areaId: address.areaId });

    const subtotal = priced.reduce((acc, l) => acc.add(l.lineTotal), new Prisma.Decimal(0));
    const total = subtotal.add(shippingFee);
    const addressSnapshot = {
      id: address.id,
      label: address.label,
      governorate: address.governorate.nameEn,
      area: address.area?.nameEn ?? null,
      details: address.details,
      recipientName: address.recipientName,
      recipientPhone: address.recipientPhone,
    };
    const quoteHash = quoteHashOf({
      addressId: address.id,
      priceLevelCode: level.code,
      lines: priced.map((l) => ({ skuId: l.skuId, qty: l.qty, unitPrice: l.unitPrice })),
      shippingFee,
      currency: 'IQD',
    });
    const draft: OrderDraft = {
      lines: priced,
      subtotal,
      shippingFee,
      total,
      governorateId: address.governorateId,
      areaId: address.areaId,
      address: addressSnapshot,
      priceLevelCode: level.code,
    };
    const order = await insertOrderInTx(tx, {
      customerId: user.id,
      idempotencyKey: `quotation:${q.id}`,
      draft,
      note: input.note ?? null,
      ip: null,
      quoteHash,
      auditAction: 'order.submit.quotation',
      eventMetadata: { quotationNumber: q.quotationNumber },
    });
    await tx.quotation.update({ where: { id }, data: { status: 'CONVERTED', convertedOrderId: order.id, respondedAt: q.respondedAt ?? new Date(), version: { increment: 1 } } });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.converted', entityType: 'quotation', entityId: id, after: { orderId: order.id, orderNumber: order.orderNumber, total: total.toFixed(0) } });
    return order;
  });
}

export const QUOTATION_SORT_KEYS = ['number', 'customer', 'issueDate', 'validUntil', 'status', 'total', 'createdAt', 'updatedAt'] as const;
export type QuotationSortKey = (typeof QUOTATION_SORT_KEYS)[number];

export type QuotationListInput = {
  q: string;
  status: '' | QuotationStatus;
  customerId: string;
  view: 'active' | 'archived';
  dateField: 'issue' | 'created' | 'updated';
  from: string;
  to: string;
  sort: QuotationSortKey;
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
};

function baghdadDayBound(day: string, end: boolean): Date {
  const d = new Date(`${day}T${end ? '23:59:59.999' : '00:00:00.000'}${BAGHDAD_OFFSET}`);
  if (Number.isNaN(d.getTime())) throw errors.validation('Date filter is not valid');
  return d;
}

export async function listQuotations(input: QuotationListInput) {
  await expireDueQuotations();
  const dateColumn = input.dateField === 'issue' ? 'issueDate' : input.dateField === 'created' ? 'createdAt' : 'updatedAt';
  const range: Prisma.DateTimeFilter = {};
  if (input.from) range.gte = baghdadDayBound(input.from, false);
  if (input.to) range.lte = baghdadDayBound(input.to, true);
  const where: Prisma.QuotationWhereInput = {
    archivedAt: input.view === 'archived' ? { not: null } : null,
    ...(input.status ? { status: input.status } : {}),
    ...(input.customerId ? { customerId: input.customerId } : {}),
    ...(input.from || input.to ? { [dateColumn]: range } : {}),
    ...(input.q
      ? {
          OR: [
            { quotationNumber: { contains: input.q, mode: 'insensitive' } },
            { customer: { phone: { contains: input.q } } },
            { customer: { customerProfile: { is: { legalName: { contains: input.q, mode: 'insensitive' } } } } },
          ],
        }
      : {}),
  };
  const dir = input.dir;
  const orderBy: Prisma.QuotationOrderByWithRelationInput =
    input.sort === 'number' ? { quotationNumber: dir }
    : input.sort === 'customer' ? { customer: { phone: dir } }
    : input.sort === 'issueDate' ? { issueDate: dir }
    : input.sort === 'validUntil' ? { validUntil: dir }
    : input.sort === 'status' ? { status: dir }
    : input.sort === 'total' ? { subtotal: dir }
    : input.sort === 'updatedAt' ? { updatedAt: dir }
    : { createdAt: dir };
  const [rows, total] = await Promise.all([
    db.quotation.findMany({
      where,
      orderBy: [orderBy, { createdAt: 'desc' }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: {
        customer: { select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } } },
        convertedOrder: { select: { orderNumber: true } },
        _count: { select: { items: true } },
      },
    }),
    db.quotation.count({ where }),
  ]);
  return {
    total,
    items: rows.map((q) => ({
      id: q.id,
      quotationNumber: q.quotationNumber,
      status: q.status,
      customerId: q.customer.id,
      customerPhone: q.customer.phone,
      customerName: q.customer.customerProfile?.legalName ?? q.customer.customerProfile?.displayName ?? null,
      convertedOrderNumber: q.convertedOrder?.orderNumber ?? null,
      itemCount: q._count.items,
      currency: q.currency,
      subtotal: q.subtotal.toFixed(0),
      issueDate: q.issueDate,
      validUntil: q.validUntil,
      createdAt: q.createdAt,
      updatedAt: q.updatedAt,
      archivedAt: q.archivedAt,
    })),
  };
}

/** Units that can be sold now: on hand minus reserved. Informational only; a quotation reserves nothing. */
async function availabilityBySku(skuIds: string[]): Promise<Map<string, number>> {
  const balances = await db.inventoryBalance.findMany({ where: { skuId: { in: skuIds } }, select: { skuId: true, physicalOnHand: true, reservedQty: true } });
  return new Map(balances.map((b) => [b.skuId, Math.max(0, b.physicalOnHand - b.reservedQty)]));
}

export async function getQuotation(id: string, opts: { availability?: boolean } = {}) {
  await expireDueQuotations();
  const q = await db.quotation.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true, currentPriceLevelId: true } } } },
      items: { orderBy: { skuSnapshot: 'asc' }, include: { sku: { select: { barcode: true } } } },
      convertedOrder: { select: { id: true, orderNumber: true } },
      notesLog: { orderBy: { createdAt: 'asc' }, include: { author: { select: { phone: true } } } },
    },
  });
  if (!q) throw errors.notFound('Quotation not found');
  const available = await availabilityBySku(q.items.map((i) => i.skuId));
  const audit = await db.auditLog.findMany({ where: { entityType: 'quotation', entityId: id }, orderBy: { occurredAt: 'desc' }, take: 100, select: { action: true, occurredAt: true, actorId: true, reason: true } });
  const actorIds = [...new Set(audit.map((a) => a.actorId).filter((x): x is string => !!x))];
  const actors = actorIds.length ? await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, phone: true } }) : [];
  const phoneOf = new Map(actors.map((a) => [a.id, a.phone]));
  return {
    id: q.id,
    quotationNumber: q.quotationNumber,
    publicId: q.publicId,
    status: q.status,
    archivedAt: q.archivedAt,
    customerId: q.customer.id,
    customerPhone: q.customer.phone,
    customerName: q.customer.customerProfile?.legalName ?? q.customer.customerProfile?.displayName ?? null,
    priceLevelCode: q.priceLevelCode,
    subtotal: q.subtotal.toFixed(0),
    currency: q.currency,
    issueDate: q.issueDate,
    validityDays: q.validityDays,
    validUntil: q.validUntil,
    sentAt: q.sentAt,
    respondedAt: q.respondedAt,
    notes: q.notes,
    terms: q.terms,
    decisionNote: q.decisionNote,
    duplicatedFromId: q.duplicatedFromId,
    convertedOrder: q.convertedOrder,
    version: q.version,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    items: q.items.map((i) => ({
      id: i.id,
      skuId: i.skuId,
      sku: i.skuSnapshot,
      barcode: i.sku.barcode,
      title: i.titleSnapshot,
      qty: i.qty,
      listUnitPrice: i.listUnitPrice.toFixed(0),
      discountPct: i.discountPct,
      unitPrice: i.unitPrice.toFixed(0),
      lineTotal: i.lineTotal.toFixed(0),
      note: i.note,
      available: opts.availability ? (available.get(i.skuId) ?? 0) : null,
    })),
    internalNotes: q.notesLog.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt, authorPhone: n.author.phone })),
    timeline: audit.map((a) => ({ action: a.action, occurredAt: a.occurredAt, actorPhone: a.actorId ? phoneOf.get(a.actorId) ?? null : null, reason: a.reason })),
  };
}

/** Product search for the quotation editor. Shows the tier price and current availability. Matches code, name or barcode. */
export async function searchQuotableSkus(actor: CurrentUser, customerId: string, q: string) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  const { level } = await db.$transaction((tx) => activeCustomerLevel(tx, customerId));
  const term = q.trim().slice(0, 60);
  if (term.length < 2) return [];
  const skus = await db.sku.findMany({
    where: {
      published: true,
      active: true,
      deletedAt: null,
      OR: [{ sku: { contains: term, mode: 'insensitive' } }, { nameEn: { contains: term, mode: 'insensitive' } }, { nameAr: { contains: term } }, { barcode: { equals: term } }],
    },
    take: 20,
    orderBy: { sku: 'asc' },
    include: { tierPrices: { where: { priceLevelId: level.id } }, inventory: { select: { physicalOnHand: true, reservedQty: true } } },
  });
  return skus.map((s) => ({
    id: s.id,
    sku: s.sku,
    barcode: s.barcode,
    nameAr: s.nameAr,
    nameEn: s.nameEn,
    unitPrice: s.tierPrices[0] ? s.tierPrices[0].amount.toFixed(0) : null,
    available: actor.permissions.has(PERMISSIONS.INVENTORY_VIEW) ? (s.inventory ? Math.max(0, s.inventory.physicalOnHand - s.inventory.reservedQty) : 0) : null,
  }));
}

/** Bulk cancellation, trash and restore. Each item runs its own audited transition; ineligible items are skipped with the reason. */
export const BULK_ACTIONS = ['cancel', 'archive', 'restore'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export async function bulkQuotationAction(actor: CurrentUser, input: { action: BulkAction; ids: string[]; reason?: string | null }) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  const ids = [...new Set(input.ids)];
  if (ids.length === 0 || ids.length > 200) throw errors.validation('Select 1 to 200 quotations');
  const reason = (input.reason ?? '').trim();
  if (input.action === 'cancel' && reason.length < 3) throw errors.validation('Give a reason (at least 3 characters) for bulk cancellation');
  const done: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const id of ids) {
    try {
      if (input.action === 'cancel') await transitionQuotation(actor, id, 'cancel', { reason });
      else if (input.action === 'archive') await archiveQuotation(actor, id);
      else await restoreQuotation(actor, id);
      done.push(id);
    } catch (e) {
      if (e instanceof AppError) skipped.push({ id, reason: e.message });
      else throw e;
    }
  }
  return { action: input.action, done, skipped };
}

/** Loads quotations for a document or workbook. Internal notes and stock levels are never included. Each export is audited. */
export async function loadQuotationsForExport(actor: CurrentUser, ids: string[], format: 'pdf' | 'xlsx' | 'html') {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_VIEW)) throw errors.forbidden();
  const unique = [...new Set(ids)];
  if (unique.length === 0 || unique.length > 200) throw errors.validation('Select 1 to 200 quotations');
  const out: Awaited<ReturnType<typeof getQuotation>>[] = [];
  for (const id of unique) out.push(await getQuotation(id, { availability: false }));
  await db.$transaction(async (tx) => {
    for (const q of out) await writeAudit(tx, { actorId: actor.id, action: 'quotation.export', entityType: 'quotation', entityId: q.id, after: { format, batchSize: out.length } });
  });
  return out;
}
