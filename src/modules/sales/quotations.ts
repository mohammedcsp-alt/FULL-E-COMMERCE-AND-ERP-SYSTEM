import 'server-only';
import { Prisma, type QuotationStatus } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { getNumberSetting } from '@/lib/settings';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { resolveShippingFee, quoteHashOf } from '@/modules/commerce/quote';
import { insertOrderInTx, type OrderDraft } from '@/modules/commerce/checkout';

/**
 * Quotations (SAL-03, D-SAL-02).
 * - Prices are read from the customer's assigned price tier and frozen as snapshots on each line.
 * - A quotation never reserves or deducts stock and never posts money. Stock and price are revalidated at conversion.
 * - Conversion refuses to replace an agreed price: if any current price differs from the snapshot, it stops with
 *   PRICE_CHANGED and the sales user must duplicate the quotation to re-price it.
 * - Validity: 7 calendar days by default, changeable by quotation.manage (1–90 days). Expiry is applied lazily on every
 *   read and before any status change, so an expired quotation can never be accepted or converted.
 *
 * Line discounts are not implemented in this version: V1 has no approved discount policy for quotations, and discounts
 * above the 10% staff limit require maker–checker, which is not wired for quotations yet (see SALES_KNOWN_LIMITATIONS).
 */

export const DEFAULT_VALIDITY_DAYS = 7;

export type QuoteItemInput = { skuId: string; qty: number };

const DAY_MS = 24 * 3600 * 1000;

async function nextQuotationNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('quotation_seq') AS n`;
  return `QT-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

/** Marks SENT quotations past their validity as EXPIRED. Safe to call often; only touches rows whose time has passed. */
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

/** Builds priced lines from the customer's current tier. Quoting does not check stock: that happens at conversion. */
async function pricedLines(tx: Tx, levelId: string, items: QuoteItemInput[]) {
  if (items.length === 0) throw errors.validation('Add at least one product');
  const ids = new Set(items.map((i) => i.skuId));
  if (ids.size !== items.length) throw errors.validation('Each product may appear only once');
  const maxQty = await getNumberSetting(tx, 'order.maxQtyPerSku', 100);
  const lines = [];
  for (const item of items) {
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > maxQty) throw errors.validation(`Quantity must be a whole number from 1 to ${maxQty}`);
    const sku = await tx.sku.findUnique({
      where: { id: item.skuId },
      include: { quality: true, tierPrices: { where: { priceLevelId: levelId } } },
    });
    if (!sku || !sku.published || !sku.active || sku.deletedAt) throw errors.conflict('One of the products is not offered');
    const tp = sku.tierPrices[0];
    if (!tp) throw errors.conflict(`No price for ${sku.sku} at this customer's price level`);
    const unitPrice = new Prisma.Decimal(tp.amount);
    lines.push({
      skuId: sku.id,
      skuSnapshot: sku.sku,
      titleSnapshot: sku.nameEn || sku.nameAr,
      qty: item.qty,
      unitPrice,
      lineTotal: unitPrice.mul(item.qty),
      qualityCode: sku.quality?.code ?? null,
      nameAr: sku.nameAr,
      nameEn: sku.nameEn,
    });
  }
  const subtotal = lines.reduce((acc, l) => acc.add(l.lineTotal), new Prisma.Decimal(0));
  return { lines, subtotal };
}

function validityOf(days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw errors.validation('Validity must be a whole number of days from 1 to 90');
  return days;
}

export async function createQuotation(
  actor: CurrentUser,
  input: { customerId: string; items: QuoteItemInput[]; validityDays?: number; notes?: string | null; terms?: string | null },
) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const { level } = await activeCustomerLevel(tx, input.customerId);
    const { lines, subtotal } = await pricedLines(tx, level.id, input.items);
    const q = await tx.quotation.create({
      data: {
        quotationNumber: await nextQuotationNumber(tx),
        customerId: input.customerId,
        status: 'DRAFT',
        priceLevelCode: level.code,
        subtotal,
        validityDays: validityOf(input.validityDays ?? DEFAULT_VALIDITY_DAYS),
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        createdById: actor.id,
        items: { create: lines.map(({ nameAr: _a, nameEn: _e, qualityCode: _q, ...l }) => l) },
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
  input: { items: QuoteItemInput[]; validityDays?: number; notes?: string | null; terms?: string | null },
) {
  if (!actor.permissions.has(PERMISSIONS.QUOTATION_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const q = await tx.quotation.findUnique({ where: { id } });
    if (!q) throw errors.notFound('Quotation not found');
    if (q.status !== 'DRAFT') throw errors.conflict('Only a draft quotation can be edited. Duplicate it to make changes.');
    const { level } = await activeCustomerLevel(tx, q.customerId);
    const { lines, subtotal } = await pricedLines(tx, level.id, input.items);
    await tx.quotationItem.deleteMany({ where: { quotationId: id } });
    const updated = await tx.quotation.update({
      where: { id },
      data: {
        subtotal,
        priceLevelCode: level.code,
        validityDays: validityOf(input.validityDays ?? q.validityDays),
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        version: { increment: 1 },
        items: { create: lines.map(({ nameAr: _a, nameEn: _e, qualityCode: _q, ...l }) => l) },
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'quotation.update', entityType: 'quotation', entityId: id, after: { subtotal: subtotal.toFixed(0), lines: lines.length } });
    return updated;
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
    const { lines, subtotal } = await pricedLines(tx, level.id, src.items.map((i) => ({ skuId: i.skuId, qty: i.qty })));
    const copy = await tx.quotation.create({
      data: {
        quotationNumber: await nextQuotationNumber(tx),
        customerId: src.customerId,
        status: 'DRAFT',
        priceLevelCode: level.code,
        subtotal,
        validityDays: src.validityDays,
        notes: src.notes,
        terms: src.terms,
        duplicatedFromId: src.id,
        createdById: actor.id,
        items: { create: lines.map(({ nameAr: _a, nameEn: _e, qualityCode: _q, ...l }) => l) },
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
      if (currentPrice === null || !currentPrice.equals(item.unitPrice)) changes.push({ sku: item.skuSnapshot, quoted: item.unitPrice.toFixed(0), current: currentPrice?.toFixed(0) ?? null });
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

export async function listQuotations(input: { q: string; status: '' | QuotationStatus; page: number; pageSize: number }) {
  await expireDueQuotations();
  const where: Prisma.QuotationWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { OR: [{ quotationNumber: { contains: input.q, mode: 'insensitive' } }, { customer: { phone: { contains: input.q } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.quotation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { customer: { select: { phone: true } } },
    }),
    db.quotation.count({ where }),
  ]);
  return {
    total,
    items: rows.map((q) => ({ id: q.id, quotationNumber: q.quotationNumber, status: q.status, customerPhone: q.customer.phone, subtotal: q.subtotal.toFixed(0), validUntil: q.validUntil, createdAt: q.createdAt })),
  };
}

export async function getQuotation(id: string) {
  await expireDueQuotations();
  const q = await db.quotation.findUnique({
    where: { id },
    include: { customer: { select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true, currentPriceLevelId: true } } } }, items: { orderBy: { skuSnapshot: 'asc' } }, convertedOrder: { select: { id: true, orderNumber: true } } },
  });
  if (!q) throw errors.notFound('Quotation not found');
  return {
    id: q.id,
    quotationNumber: q.quotationNumber,
    status: q.status,
    customerId: q.customer.id,
    customerPhone: q.customer.phone,
    customerName: q.customer.customerProfile?.legalName ?? q.customer.customerProfile?.displayName ?? null,
    priceLevelCode: q.priceLevelCode,
    subtotal: q.subtotal.toFixed(0),
    currency: q.currency,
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
    items: q.items.map((i) => ({ id: i.id, skuId: i.skuId, sku: i.skuSnapshot, title: i.titleSnapshot, qty: i.qty, unitPrice: i.unitPrice.toFixed(0), lineTotal: i.lineTotal.toFixed(0) })),
  };
}

/** Product search for the quotation editor. Shows the price the customer would be quoted at their current tier. */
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
      OR: [{ sku: { contains: term, mode: 'insensitive' } }, { nameEn: { contains: term, mode: 'insensitive' } }, { nameAr: { contains: term } }],
    },
    take: 20,
    orderBy: { sku: 'asc' },
    include: { tierPrices: { where: { priceLevelId: level.id } } },
  });
  return skus.map((s) => ({ id: s.id, sku: s.sku, nameAr: s.nameAr, nameEn: s.nameEn, unitPrice: s.tierPrices[0] ? s.tierPrices[0].amount.toFixed(0) : null }));
}
