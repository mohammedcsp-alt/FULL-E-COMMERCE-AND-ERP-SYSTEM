import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma, type OrderStatus } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { AppError, errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { getNumberSetting } from '@/lib/settings';
import { addHours } from '@/lib/time';
import { newPublicId } from '@/lib/public-id';
import { nextSalesOrderNumber } from '@/modules/commerce/checkout';
import { notify } from '@/modules/notifications/notify';
import { reserveLines } from '@/modules/inventory/inventory';
import { ensureFulfillmentJob } from '@/modules/fulfillment/service';
import { resolveCancellation } from '@/modules/commerce/orders';
import { resolveShippingFee } from '@/modules/commerce/quote';
import { assertDiscountAllowed } from '@/modules/sales/discounts';
import { createApprovalRequestInTx } from '@/modules/sales/approvals';
import { applyDiscount, DISCOUNT_RULES, needsApproval, parseDiscount, type DiscountInput } from '@/modules/sales/order-pricing';

/**
 * Sales orders: one authoritative engine shared with the storefront (commerce/checkout) and quotation conversion.
 *
 * - Manual orders start as DRAFT rows (no stock reservation, no fulfilment job, invisible to the storefront).
 * - Issuing a draft re-prices every line against the current customer tier, refuses on any price change,
 *   reserves stock once (no negative stock), creates the fulfilment job and an event, and audits the transition.
 * - Drafts can be moved to trash and restored. Issued orders are never edited; they are cancelled through the
 *   maker-checker cancellation flow (requester and decider must differ).
 */

export const SALES_CHANNELS = [
  { code: 'WHOLESALE', ar: 'جملة', en: 'Wholesale' },
  { code: 'RETAIL', ar: 'مفرق', en: 'Retail' },
] as const;
export const SALES_CHANNEL_CODES = SALES_CHANNELS.map((c) => c.code);

export const SALES_ORDER_SORT_KEYS = ['orderNumber', 'issueDate', 'totalCod', 'status', 'createdAt', 'updatedAt'] as const;
export type SalesOrderSortKey = (typeof SALES_ORDER_SORT_KEYS)[number];

const DAY_MS = 24 * 3600 * 1000;
const BAGHDAD_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' });
const todayBaghdad = () => BAGHDAD_DAY.format(new Date());
/** Date-only columns store UTC midnight of the calendar day. */
const dateOnly = (day: string) => new Date(`${day}T00:00:00.000Z`);
const baghdadStart = (day: string) => new Date(`${day}T00:00:00+03:00`);

function requireManage(actor: CurrentUser) {
  if (!actor.permissions.has(PERMISSIONS.ORDER_EDIT_ADMIN)) throw errors.forbidden();
}

// ---------------------------------------------------------------- pricing and lines

export type DraftLineInput = { skuId: string; qty: number; note?: string | null; discount?: DiscountInput | null };
export type DraftInput = {
  customerId: string;
  salesChannel: string;
  issueDate?: string | null;
  deliveryDate?: string | null;
  shippingRequested?: boolean;
  generalNote?: string | null;
  orderDiscount?: DiscountInput | null;
  lines: DraftLineInput[];
};

export async function customerForOrder(tx: Tx, customerId: string) {
  const user = await tx.user.findUnique({
    where: { id: customerId },
    include: { customerProfile: { include: { priceLevel: true } } },
  });
  if (!user || user.userType !== 'CUSTOMER') throw errors.validation('Select a customer');
  if (user.status !== 'ACTIVE') throw errors.conflict('This customer account is not active');
  const level = user.customerProfile?.priceLevel;
  if (!level) throw errors.conflict('This customer has no price level assigned');
  const address = await tx.address.findFirst({
    where: { customerId, deletedAt: null },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    include: { governorate: true, area: true },
  });
  if (!address) throw errors.conflict('This customer has no delivery address. Add one before creating a sales order.');
  return { user, level, address };
}

/** Prices each line at the customer's current tier, then applies the line discount. Duplicate products are refused. */
async function priceLines(tx: Tx, levelId: string, lines: DraftLineInput[]) {
  if (lines.length === 0) throw errors.validation('Add at least one product');
  if (lines.length > 200) throw errors.validation('A sales order can hold at most 200 lines');
  const seen = new Set<string>();
  const maxQty = await getNumberSetting(tx, 'order.maxQtyPerSku', 100);
  const priced = [];
  for (const line of lines) {
    if (seen.has(line.skuId)) throw errors.validation('Each product can appear once per order. Change its quantity instead.');
    seen.add(line.skuId);
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > maxQty) throw errors.validation(`Quantity must be a whole number from 1 to ${maxQty}`);
    const sku = await tx.sku.findUnique({
      where: { id: line.skuId },
      include: { tierPrices: { where: { priceLevelId: levelId } }, quality: { select: { code: true } } },
    });
    if (!sku || !sku.published || !sku.active || sku.deletedAt) throw errors.validation('A selected product is no longer available for sale');
    const price = sku.tierPrices[0]?.amount;
    if (!price) throw errors.validation(`No price for ${sku.sku} at this customer's price level`);
    const base = price.mul(line.qty);
    const discount = parseDiscount(line.discount, `Line ${sku.sku}`);
    const applied = applyDiscount(base, discount, `Line ${sku.sku}`);
    priced.push({
      skuId: sku.id,
      sku: sku.sku,
      title: sku.nameEn || sku.nameAr,
      qualityCode: sku.quality?.code ?? null,
      qty: line.qty,
      unitPrice: price,
      base,
      discountKind: discount.kind,
      discountValue: new Prisma.Decimal(discount.value),
      lineDiscount: applied.amount,
      effectivePct: applied.effectivePct,
      lineTotal: base.sub(applied.amount),
      note: line.note?.trim() ? line.note.trim().slice(0, 300) : null,
    });
  }
  return priced;
}

function parseDay(value: string | null | undefined, field: string): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw errors.validation(`${field} must be a date (YYYY-MM-DD)`);
  return value;
}

function assertChannel(code: string) {
  if (!(SALES_CHANNEL_CODES as readonly string[]).includes(code)) throw errors.validation('Select a sales channel');
}

/** The largest effective discount percentage in the order (lines and order level). */
function maxEffectivePct(priced: Array<{ effectivePct: number }>, orderPct: number): number {
  return Math.max(orderPct, ...priced.map((l) => l.effectivePct), 0);
}

/**
 * Builds the order header: line and order discounts, the approval check, and the shipping fee.
 * Shipping comes from the same rate service as storefront checkout. A missing rate is recorded as PENDING
 * configuration (shippingPending) and is never treated as a zero-cost shipment.
 */
async function draftHeader(tx: Tx, input: DraftInput, orderId: string | null) {
  assertChannel(input.salesChannel);
  const { level, address } = await customerForOrder(tx, input.customerId);
  const priced = await priceLines(tx, level.id, input.lines);
  const linesNet = priced.reduce((acc, l) => acc.add(l.lineTotal), new Prisma.Decimal(0));
  const orderDiscountInput = parseDiscount(input.orderDiscount, 'Order discount');
  const orderApplied = applyDiscount(linesNet, orderDiscountInput, 'Order discount');
  const subtotal = linesNet.sub(orderApplied.amount);

  const pct = maxEffectivePct(priced, orderApplied.effectivePct);
  if (needsApproval(pct)) {
    if (!orderId) throw errors.validation(`A discount above ${DISCOUNT_RULES.limitPercent}% needs approval. Save the draft first, then request the discount override.`);
    await assertDiscountAllowed(tx, orderId, pct, 'order');
  }

  const shippingRequested = Boolean(input.shippingRequested);
  let shippingFee = new Prisma.Decimal(0);
  let shippingPending = false;
  let shippingSnapshot: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
  if (shippingRequested) {
    const rate = await resolveShippingFee(tx, address.governorateId, address.areaId);
    if (rate === null) {
      shippingPending = true;
    } else {
      shippingFee = rate;
      shippingSnapshot = { amount: rate.toFixed(0), governorateId: address.governorateId, areaId: address.areaId, resolvedAt: new Date().toISOString() };
    }
  }

  const addressSnapshot = {
    label: address.label ?? address.governorate.nameAr,
    governorate: address.governorate.nameAr,
    area: address.area?.nameAr ?? null,
    details: address.details,
    recipientName: address.recipientName,
    recipientPhone: address.recipientPhone,
  };
  return {
    level,
    priced,
    subtotal,
    header: {
      customerId: input.customerId,
      salesChannel: input.salesChannel,
      issueDate: parseDay(input.issueDate, 'Issue date') ? dateOnly(parseDay(input.issueDate, 'Issue date')!) : dateOnly(todayBaghdad()),
      deliveryDate: parseDay(input.deliveryDate, 'Delivery date') ? dateOnly(parseDay(input.deliveryDate, 'Delivery date')!) : null,
      shippingRequested,
      shippingPending,
      shippingSnapshot,
      generalNote: input.generalNote?.trim() ? input.generalNote.trim().slice(0, 1000) : null,
      orderDiscountKind: orderDiscountInput.kind,
      orderDiscountValue: new Prisma.Decimal(orderDiscountInput.value),
      orderDiscountAmount: orderApplied.amount,
      governorateId: address.governorateId,
      areaId: address.areaId,
      addressSnapshot: addressSnapshot as Prisma.InputJsonValue,
      priceLevelCode: level.code,
      subtotal,
      shippingFee,
      totalCod: subtotal.add(shippingFee),
    },
  };
}

function itemRows(priced: Awaited<ReturnType<typeof priceLines>>, priceLevelCode: string) {
  return priced.map((l) => ({
    skuId: l.skuId,
    skuSnapshot: l.sku,
    titleSnapshot: l.title,
    qualitySnapshot: l.qualityCode,
    qty: l.qty,
    unitPrice: l.unitPrice,
    lineTotal: l.lineTotal,
    lineDiscount: l.lineDiscount,
    discountKind: l.discountKind,
    discountValue: l.discountValue,
    priceLevelCode,
    note: l.note,
  }));
}

// ---------------------------------------------------------------- draft lifecycle

/** Creates a draft. A draft reserves nothing and is invisible to the storefront. */
export async function createSalesOrderDraft(actor: CurrentUser, input: DraftInput) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    const { priced, header } = await draftHeader(tx, input, null);
    const order = await tx.order.create({
      data: {
        ...header,
        orderNumber: await nextSalesOrderNumber(tx),
        publicId: newPublicId(),
        source: 'MANUAL',
        branchCode: 'MAIN',
        status: 'DRAFT',
        currency: 'IQD',
        idempotencyKey: `draft:${randomUUID()}`,
        version: 1,
        createdById: actor.id,
        issueDate: null,
        items: { create: itemRows(priced, header.priceLevelCode) },
      },
    });
    await tx.orderEvent.create({ data: { orderId: order.id, eventType: 'DRAFT_CREATED', fromStatus: null, toStatus: 'DRAFT', actorId: actor.id } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'sales_order.create',
      entityType: 'order',
      entityId: order.id,
      after: { orderNumber: order.orderNumber, lines: priced.length, total: header.totalCod.toFixed(0), orderDiscount: header.orderDiscountAmount.toFixed(0), lineDiscounts: priced.reduce((a, l) => a.add(l.lineDiscount), new Prisma.Decimal(0)).toFixed(0), shippingPending: header.shippingPending },
    });
    return { id: order.id, orderNumber: order.orderNumber };
  });
}

/** Replaces a draft's header and lines. Issued orders are refused. Discount changes are audited with before and after. */
export async function updateSalesOrderDraft(actor: CurrentUser, orderId: string, input: DraftInput) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    const current = await tx.order.findUnique({
      where: { id: orderId },
      select: { status: true, archivedAt: true, orderNumber: true, totalCod: true, orderDiscountAmount: true, items: { select: { lineDiscount: true } } },
    });
    if (!current) throw errors.notFound('Sales order not found');
    if (current.status !== 'DRAFT') throw errors.conflict('Only a draft can be edited. Issued orders are changed through cancellation.');
    if (current.archivedAt) throw errors.conflict('Restore the draft from the trash before editing it');
    const { priced, header } = await draftHeader(tx, input, orderId);
    await tx.orderItem.deleteMany({ where: { orderId } });
    await tx.order.update({ where: { id: orderId }, data: { ...header, version: { increment: 1 }, items: { create: itemRows(priced, header.priceLevelCode) } } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'sales_order.update',
      entityType: 'order',
      entityId: orderId,
      before: { total: current.totalCod.toFixed(0), orderDiscount: current.orderDiscountAmount.toFixed(0), lineDiscounts: current.items.reduce((a, i) => a.add(i.lineDiscount), new Prisma.Decimal(0)).toFixed(0) },
      after: { lines: priced.length, total: header.totalCod.toFixed(0), orderDiscount: header.orderDiscountAmount.toFixed(0), lineDiscounts: priced.reduce((a, l) => a.add(l.lineDiscount), new Prisma.Decimal(0)).toFixed(0), shippingPending: header.shippingPending },
    });
    return { id: orderId, orderNumber: current.orderNumber };
  });
}

/** Staff request for an order discount above the limit. The approval is decided by a different manager (maker-checker). */
export async function requestOrderDiscountOverride(actor: CurrentUser, orderId: string, percent: number, reason: string) {
  requireManage(actor);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw errors.validation('Discount must be a whole percentage from 1 to 100');
  if (!needsApproval(percent)) throw errors.validation(`Discounts up to ${DISCOUNT_RULES.limitPercent}% do not need an override`);
  const text = reason.trim();
  if (text.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  const key = `discount-override:order:${orderId}:${percent}`;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    const o = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, archivedAt: true } });
    if (!o) throw errors.notFound('Sales order not found');
    if (o.status !== 'DRAFT' || o.archivedAt) throw errors.conflict('Discount overrides apply only to a draft sales order');
    const existing = await tx.approvalRequest.findUnique({ where: { idempotencyKey: key } });
    if (existing) return { approvalId: existing.id, status: existing.status, replayed: true };
    const req = await createApprovalRequestInTx(tx, {
      kind: 'DISCOUNT_OVERRIDE',
      subjectType: 'order',
      subjectId: o.id,
      payload: { percent } as Prisma.InputJsonValue,
      reason: text,
      makerId: actor.id,
      idempotencyKey: key,
    });
    return { approvalId: req.id, status: req.status, replayed: false };
  });
}

/**
 * Issues a draft: re-prices against the current tier and re-checks discounts and shipping. Any change refuses the
 * issue. Reserves stock once, creates the fulfilment job and records the transition. Concurrent issues serialise
 * on the row lock; the second sees SUBMITTED.
 */
export async function issueSalesOrder(actor: CurrentUser, orderId: string) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) throw errors.notFound('Sales order not found');
    if (order.status !== 'DRAFT') throw errors.conflict(`This sales order is already ${order.status === 'SUBMITTED' ? 'issued' : order.status.toLowerCase().replace(/_/g, ' ')}`);
    if (order.archivedAt) throw errors.conflict('Restore the draft from the trash before issuing it');
    if (order.items.length === 0) throw errors.validation('Add at least one product before issuing');

    const level = await tx.priceLevel.findUnique({ where: { code: order.priceLevelCode } });
    if (!level) throw errors.conflict('The price level of this order no longer exists');
    const changes: Array<{ sku: string; quoted: string; current: string | null }> = [];
    for (const item of order.items) {
      const tier = await tx.tierPrice.findUnique({ where: { skuId_priceLevelId: { skuId: item.skuId, priceLevelId: level.id } } });
      const current = tier ? tier.amount : null;
      if (!current || !current.equals(item.unitPrice)) changes.push({ sku: item.skuSnapshot, quoted: item.unitPrice.toFixed(0), current: current ? current.toFixed(0) : null });
    }
    if (changes.length) throw errors.priceChanged('Prices changed since this draft was saved. Review the lines and save again before issuing.', { changes });

    // Discounts: recompute the largest effective percentage from the stored values and require an approved override above the limit.
    let maxPct = 0;
    for (const item of order.items) {
      if (item.discountKind === 'PERCENT') maxPct = Math.max(maxPct, Number(item.discountValue));
      else if (item.discountKind === 'AMOUNT') maxPct = Math.max(maxPct, Math.ceil(item.lineDiscount.mul(100).div(item.unitPrice.mul(item.qty)).toNumber()));
    }
    if (order.orderDiscountKind === 'PERCENT') maxPct = Math.max(maxPct, Number(order.orderDiscountValue));
    else if (order.orderDiscountKind === 'AMOUNT' && order.orderDiscountAmount.gt(0)) {
      const linesNet = order.items.reduce((acc, i) => acc.add(i.lineTotal), new Prisma.Decimal(0));
      maxPct = Math.max(maxPct, Math.ceil(order.orderDiscountAmount.mul(100).div(linesNet).toNumber()));
    }
    if (needsApproval(maxPct)) await assertDiscountAllowed(tx, order.id, maxPct, 'order');

    // Shipping: a required rate must exist and must still equal the figure on the draft.
    if (order.shippingRequested) {
      const rate = await resolveShippingFee(tx, order.governorateId, order.areaId);
      if (rate === null) throw errors.shippingMissing('The shipping rate for this area is pending configuration. Configure the rate before issuing.', { pending: true });
      if (!rate.equals(order.shippingFee)) throw errors.priceChanged('The shipping rate changed since this draft was saved. Save the draft again before issuing.', { quoted: order.shippingFee.toFixed(0), current: rate.toFixed(0) });
    }

    const issuedAt = new Date();
    const hours = await getNumberSetting(tx, 'reservation.hours', 24);
    await reserveLines(tx, {
      orderId: order.id,
      lines: order.items.map((i) => ({ skuId: i.skuId, qty: i.qty })),
      expiresAt: addHours(issuedAt, Math.min(168, Math.max(1, hours))),
      actorId: actor.id,
    });
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'SUBMITTED', issuedAt, issueDate: order.issueDate ?? dateOnly(todayBaghdad()), version: { increment: 1 } },
    });
    await ensureFulfillmentJob(tx, order.id);
    await tx.orderEvent.create({ data: { orderId: order.id, eventType: 'ISSUED', fromStatus: 'DRAFT', toStatus: 'SUBMITTED', actorId: actor.id } });
    await notify(tx, order.customerId, 'order.submitted', { orderNumber: order.orderNumber });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_order.issue', entityType: 'order', entityId: order.id, after: { orderNumber: order.orderNumber, total: order.totalCod.toFixed(0), lines: order.items.length, maxDiscountPct: maxPct } });
    return { id: order.id, orderNumber: order.orderNumber, status: 'SUBMITTED' as const };
  });
}

/** Moves a draft to the trash. Only drafts can be trashed; issued orders are cancelled instead. */
export async function archiveSalesOrder(actor: CurrentUser, orderId: string) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { status: true, archivedAt: true, orderNumber: true } });
    if (!order) throw errors.notFound('Sales order not found');
    if (order.status !== 'DRAFT') throw errors.conflict('Only a draft can be moved to the trash. Issued orders are cancelled instead.');
    if (order.archivedAt) throw errors.conflict('This draft is already in the trash');
    await tx.order.update({ where: { id: orderId }, data: { archivedAt: new Date(), version: { increment: 1 } } });
    await tx.orderEvent.create({ data: { orderId, eventType: 'ARCHIVED', fromStatus: 'DRAFT', toStatus: 'DRAFT', actorId: actor.id } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_order.archive', entityType: 'order', entityId: orderId, after: { orderNumber: order.orderNumber } });
    return { id: orderId, archived: true };
  });
}

export async function restoreSalesOrder(actor: CurrentUser, orderId: string) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { status: true, archivedAt: true, orderNumber: true } });
    if (!order) throw errors.notFound('Sales order not found');
    if (!order.archivedAt) throw errors.conflict('This sales order is not in the trash');
    await tx.order.update({ where: { id: orderId }, data: { archivedAt: null, version: { increment: 1 } } });
    await tx.orderEvent.create({ data: { orderId, eventType: 'RESTORED', fromStatus: order.status, toStatus: order.status, actorId: actor.id } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_order.restore', entityType: 'order', entityId: orderId, after: { orderNumber: order.orderNumber } });
    return { id: orderId, archived: false };
  });
}

export async function addSalesOrderNote(actor: CurrentUser, orderId: string, body: string) {
  requireManage(actor);
  const text = body.trim();
  if (text.length < 1 || text.length > 1000) throw errors.validation('Write a note between 1 and 1000 characters');
  return db.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true } });
    if (!order) throw errors.notFound('Sales order not found');
    const note = await tx.orderNote.create({ data: { orderId, authorId: actor.id, body: text } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_order.note', entityType: 'order', entityId: orderId, after: { noteId: note.id } });
    return note;
  });
}

// ---------------------------------------------------------------- staff cancellation (maker-checker)

/** Staff request to cancel an issued order. The decision must be taken by a different manager. */
export async function requestStaffCancellation(actor: CurrentUser, orderId: string, reason: string) {
  requireManage(actor);
  const text = reason.trim();
  if (text.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { cancellation: true } });
    if (!order) throw errors.notFound('Sales order not found');
    if (order.status !== 'SUBMITTED' && order.status !== 'ON_HOLD_LOCAL') throw errors.conflict(`Orders in status ${order.status} cannot be cancelled`);
    if (order.cancellation?.status === 'PENDING') throw errors.conflict('A cancellation request is already pending');
    await tx.cancellationRequest.upsert({
      where: { orderId },
      update: { status: 'PENDING', reason: text, requestedById: actor.id, decidedById: null, decidedAt: null, decisionNote: null },
      create: { orderId, requestedById: actor.id, reason: text, status: 'PENDING' },
    });
    await tx.order.update({ where: { id: orderId }, data: { status: 'CANCELLATION_REQUESTED', version: { increment: 1 } } });
    await tx.orderEvent.create({ data: { orderId, eventType: 'CANCELLATION_REQUESTED', fromStatus: order.status, toStatus: 'CANCELLATION_REQUESTED', actorId: actor.id, reason: text } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_order.cancel.request', entityType: 'order', entityId: orderId, reason: text });
    return { id: orderId, status: 'CANCELLATION_REQUESTED' as const };
  });
}

export async function decideStaffCancellation(actor: CurrentUser, orderId: string, approve: boolean, reason: string) {
  if (!actor.permissions.has(PERMISSIONS.ORDER_CANCEL_APPROVE)) throw errors.forbidden();
  const req = await db.cancellationRequest.findUnique({ where: { orderId }, select: { requestedById: true, status: true } });
  if (!req || req.status !== 'PENDING') throw errors.conflict('No pending cancellation request for this order');
  if (req.requestedById === actor.id) throw errors.forbidden('The person who requested the cancellation cannot decide it');
  return resolveCancellation({ actorId: actor.id, orderId, approve, reason: reason.trim() || (approve ? 'approved' : 'rejected') });
}

// ---------------------------------------------------------------- lists

export type SalesOrderListInput = {
  view: 'active' | 'archived';
  status?: string;
  customerId?: string;
  channel?: string;
  deliveryNotice?: 'any' | 'with' | 'without';
  dateField: 'issue' | 'created' | 'updated';
  from?: string;
  to?: string;
  q?: string;
  sort: SalesOrderSortKey;
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
};

const STATUS_VALUES: OrderStatus[] = ['DRAFT', 'SUBMITTED', 'ON_HOLD_LOCAL', 'CANCELLATION_REQUESTED', 'CANCELLED'];

function listWhere(input: SalesOrderListInput): Prisma.OrderWhereInput {
  const and: Prisma.OrderWhereInput[] = [];
  and.push(input.view === 'archived' ? { archivedAt: { not: null } } : { archivedAt: null });
  if (input.status) {
    if (!(STATUS_VALUES as string[]).includes(input.status)) throw errors.validation('Unknown status');
    and.push({ status: input.status as OrderStatus });
  }
  if (input.customerId) and.push({ customerId: input.customerId });
  if (input.channel) {
    assertChannel(input.channel);
    and.push({ salesChannel: input.channel });
  }
  if (input.deliveryNotice === 'with') and.push({ deliveryNotes: { some: {} } });
  if (input.deliveryNotice === 'without') and.push({ deliveryNotes: { none: {} } });
  if (input.from || input.to) {
    const field = input.dateField === 'issue' ? 'issueDate' : input.dateField === 'created' ? 'submittedAt' : 'updatedAt';
    const range: Prisma.DateTimeFilter | Prisma.DateTimeNullableFilter = {};
    if (input.dateField === 'issue') {
      if (input.from) Object.assign(range, { gte: dateOnly(parseDay(input.from, 'From')!) });
      if (input.to) Object.assign(range, { lte: dateOnly(parseDay(input.to, 'To')!) });
    } else {
      if (input.from) Object.assign(range, { gte: baghdadStart(parseDay(input.from, 'From')!) });
      if (input.to) Object.assign(range, { lt: new Date(baghdadStart(parseDay(input.to, 'To')!).getTime() + DAY_MS) });
    }
    and.push({ [field]: range } as Prisma.OrderWhereInput);
  }
  const q = (input.q ?? '').trim().slice(0, 80);
  if (q) {
    and.push({
      OR: [
        { orderNumber: { contains: q.toUpperCase() } },
        { publicId: q },
        { quotation: { quotationNumber: { contains: q.toUpperCase() } } },
        { customer: { phone: { contains: q } } },
        { customer: { customerProfile: { displayName: { contains: q, mode: 'insensitive' } } } },
      ],
    });
  }
  return { AND: and };
}

function orderBy(input: SalesOrderListInput): Prisma.OrderOrderByWithRelationInput {
  const d = input.dir;
  switch (input.sort) {
    case 'orderNumber': return { orderNumber: d };
    case 'issueDate': return { issueDate: d };
    case 'totalCod': return { totalCod: d };
    case 'status': return { status: d };
    case 'updatedAt': return { updatedAt: d };
    default: return { submittedAt: d };
  }
}

export async function listSalesOrders(actor: CurrentUser, input: SalesOrderListInput) {
  if (!actor.permissions.has(PERMISSIONS.ORDER_VIEW)) throw errors.forbidden();
  const where = listWhere(input);
  const [rows, total, counts] = await Promise.all([
    db.order.findMany({
      where,
      orderBy: orderBy(input),
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: {
        customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } },
        quotation: { select: { quotationNumber: true } },
        items: { select: { qty: true } },
        deliveryNotes: { orderBy: { issuedAt: 'desc' }, take: 1, select: { deliveryNoteNumber: true, status: true } },
        _count: { select: { invoices: true } },
        fulfillmentJob: { select: { status: true } },
        backorders: { where: { status: { in: ['OPEN', 'PARTIALLY_ALLOCATED'] } }, select: { id: true } },
      },
    }),
    db.order.count({ where }),
    db.order.groupBy({ by: ['status'], where: { archivedAt: input.view === 'archived' ? { not: null } : null }, _count: { _all: true } }),
  ]);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Record<string, number>;
  return {
    total,
    counters: {
      drafts: byStatus.DRAFT ?? 0,
      issued: byStatus.SUBMITTED ?? 0,
      onHold: byStatus.ON_HOLD_LOCAL ?? 0,
      cancellationRequested: byStatus.CANCELLATION_REQUESTED ?? 0,
      cancelled: byStatus.CANCELLED ?? 0,
    },
    items: rows.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      quotationNumber: o.quotation?.quotationNumber ?? null,
      customerName: o.customer.customerProfile?.legalName ?? o.customer.customerProfile?.displayName ?? null,
      customerPhone: o.customer.phone,
      currency: o.currency,
      issueDate: o.issueDate,
      deliveryDate: o.deliveryDate,
      status: o.status,
      salesChannel: o.salesChannel,
      lineCount: o.items.length,
      unitCount: o.items.reduce((acc, i) => acc + i.qty, 0),
      deliveryNotice: o.deliveryNotes[0] ? { number: o.deliveryNotes[0].deliveryNoteNumber, status: o.deliveryNotes[0].status } : null,
      invoiceCount: o._count.invoices,
      fulfillmentStatus: o.fulfillmentJob?.status ?? null,
      awaitingSupply: o.backorders.length > 0,
      totalCod: o.totalCod.toFixed(0),
      submittedAt: o.submittedAt,
      updatedAt: o.updatedAt,
      archivedAt: o.archivedAt,
    })),
  };
}

// ---------------------------------------------------------------- detail

export async function getSalesOrder(actor: CurrentUser, id: string, opts: { availability?: boolean } = {}) {
  if (!actor.permissions.has(PERMISSIONS.ORDER_VIEW)) throw errors.forbidden();
  const o = await db.order.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } } },
      quotation: { select: { id: true, quotationNumber: true } },
      items: { orderBy: { createdAt: 'asc' }, include: { sku: { select: { barcode: true } } } },
      events: { orderBy: { occurredAt: 'asc' } },
      noteLog: { orderBy: { createdAt: 'asc' }, include: { author: { select: { phone: true } } } },
      deliveryNotes: { orderBy: { issuedAt: 'desc' }, select: { id: true, deliveryNoteNumber: true, status: true, issuedAt: true } },
      invoices: { orderBy: { issuedAt: 'desc' }, select: { id: true, invoiceNumber: true, status: true, issuedAt: true } },
      fulfillmentJob: { select: { status: true, prepDocumentNo: true } },
      cancellation: { select: { status: true, reason: true, requestedById: true } },
    },
  });
  if (!o) throw errors.notFound('Sales order not found');
  const skuIds = o.items.map((i) => i.skuId);
  const availability =
    opts.availability && actor.permissions.has(PERMISSIONS.INVENTORY_VIEW)
      ? new Map((await db.inventoryBalance.findMany({ where: { skuId: { in: skuIds } }, select: { skuId: true, physicalOnHand: true, reservedQty: true } })).map((b) => [b.skuId, Math.max(0, b.physicalOnHand - b.reservedQty)]))
      : null;
  const audit = await db.auditLog.findMany({ where: { entityType: 'order', entityId: id }, orderBy: { occurredAt: 'desc' }, take: 100, select: { action: true, occurredAt: true, actorId: true, reason: true } });
  const actorIds = [...new Set(audit.map((a) => a.actorId).filter((x): x is string => !!x))];
  const actors = actorIds.length ? await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, phone: true } }) : [];
  const phoneOf = new Map(actors.map((a) => [a.id, a.phone]));
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    publicId: o.publicId,
    status: o.status,
    source: o.source,
    archivedAt: o.archivedAt,
    issuedAt: o.issuedAt,
    issueDate: o.issueDate,
    deliveryDate: o.deliveryDate,
    salesChannel: o.salesChannel,
    branchCode: o.branchCode,
    currency: o.currency,
    shippingRequested: o.shippingRequested,
    customerId: o.customer.id,
    customerPhone: o.customer.phone,
    customerName: o.customer.customerProfile?.legalName ?? o.customer.customerProfile?.displayName ?? null,
    quotation: o.quotation,
    priceLevelCode: o.priceLevelCode,
    addressSnapshot: o.addressSnapshot,
    subtotal: o.subtotal.toFixed(0),
    shippingFee: o.shippingFee.toFixed(0),
    shippingPending: o.shippingPending,
    orderDiscount: { kind: o.orderDiscountKind, value: o.orderDiscountValue.toFixed(0), amount: o.orderDiscountAmount.toFixed(0) },
    totalCod: o.totalCod.toFixed(0),
    generalNote: o.generalNote,
    version: o.version,
    submittedAt: o.submittedAt,
    updatedAt: o.updatedAt,
    fulfillment: o.fulfillmentJob ? { status: o.fulfillmentJob.status, documentNo: o.fulfillmentJob.prepDocumentNo } : null,
    cancellation: o.cancellation ? { status: o.cancellation.status, reason: o.cancellation.reason, requestedByMe: o.cancellation.requestedById === actor.id } : null,
    deliveryNotices: o.deliveryNotes,
    invoices: o.invoices,
    items: o.items.map((i) => ({
      id: i.id,
      skuId: i.skuId,
      sku: i.skuSnapshot,
      barcode: i.sku.barcode,
      title: i.titleSnapshot,
      qty: i.qty,
      unitPrice: i.unitPrice.toFixed(0),
      discount: i.discountKind ? { kind: i.discountKind, value: i.discountValue.toFixed(0) } : null,
      lineDiscount: i.lineDiscount.toFixed(0),
      lineTotal: i.lineTotal.toFixed(0),
      note: i.note,
      available: availability ? (availability.get(i.skuId) ?? 0) : null,
    })),
    internalNotes: o.noteLog.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt, authorPhone: n.author.phone })),
    timeline: [
      ...o.events.map((e) => ({ action: e.eventType, occurredAt: e.occurredAt, actorPhone: e.actorId ? phoneOf.get(e.actorId) ?? null : null, reason: e.reason })),
      ...audit.map((a) => ({ action: a.action, occurredAt: a.occurredAt, actorPhone: a.actorId ? phoneOf.get(a.actorId) ?? null : null, reason: a.reason })),
    ].sort((x, y) => new Date(y.occurredAt).getTime() - new Date(x.occurredAt).getTime()),
  };
}

// ---------------------------------------------------------------- product search

export async function searchSalesSkus(actor: CurrentUser, customerId: string, q: string, mode: 'all' | 'name' | 'sku' | 'barcode' = 'all', stock: 'all' | 'available' | 'out' = 'all') {
  requireManage(actor);
  const { level } = await db.$transaction((tx) => customerForOrder(tx, customerId));
  const term = q.trim().slice(0, 60);
  if (term.length < 2) return [];
  const textOr: Prisma.SkuWhereInput[] =
    mode === 'sku' ? [{ sku: { contains: term, mode: 'insensitive' } }]
      : mode === 'barcode' ? [{ barcode: { equals: term } }]
        : mode === 'name' ? [{ nameEn: { contains: term, mode: 'insensitive' } }, { nameAr: { contains: term } }]
          : [{ sku: { contains: term, mode: 'insensitive' } }, { nameEn: { contains: term, mode: 'insensitive' } }, { nameAr: { contains: term } }, { barcode: { equals: term } }];
  const skus = await db.sku.findMany({
    where: { published: true, active: true, deletedAt: null, OR: textOr },
    take: 50,
    orderBy: { sku: 'asc' },
    include: { tierPrices: { where: { priceLevelId: level.id } }, inventory: { select: { physicalOnHand: true, reservedQty: true } } },
  });
  const canStock = actor.permissions.has(PERMISSIONS.INVENTORY_VIEW);
  return skus
    .map((s) => {
      const available = s.inventory ? Math.max(0, s.inventory.physicalOnHand - s.inventory.reservedQty) : 0;
      return {
        id: s.id,
        sku: s.sku,
        barcode: s.barcode,
        nameAr: s.nameAr,
        nameEn: s.nameEn,
        unitPrice: s.tierPrices[0] ? s.tierPrices[0].amount.toFixed(0) : null,
        available: canStock ? available : null,
      };
    })
    .filter((s) => stock === 'all' || !canStock || (stock === 'available' ? (s.available ?? 0) > 0 : (s.available ?? 0) === 0));
}

// ---------------------------------------------------------------- bulk and export

export const SALES_BULK_ACTIONS = ['archive', 'restore'] as const;
export type SalesBulkAction = (typeof SALES_BULK_ACTIONS)[number];

export async function bulkSalesOrderAction(actor: CurrentUser, input: { action: SalesBulkAction; ids: string[] }) {
  requireManage(actor);
  const ids = [...new Set(input.ids)];
  if (ids.length === 0 || ids.length > 200) throw errors.validation('Select 1 to 200 sales orders');
  const done: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const id of ids) {
    try {
      if (input.action === 'archive') await archiveSalesOrder(actor, id);
      else await restoreSalesOrder(actor, id);
      done.push(id);
    } catch (e) {
      if (e instanceof AppError) skipped.push({ id, reason: e.message });
      else throw e;
    }
  }
  return { action: input.action, done, skipped };
}

/** Loads sales orders for a document or workbook. Internal notes and stock levels are never included. Each export is audited. */
export async function loadSalesOrdersForExport(actor: CurrentUser, ids: string[], format: 'pdf' | 'xlsx' | 'html') {
  if (!actor.permissions.has(PERMISSIONS.ORDER_VIEW)) throw errors.forbidden();
  const unique = [...new Set(ids)];
  if (unique.length === 0 || unique.length > 200) throw errors.validation('Select 1 to 200 sales orders');
  const out: Awaited<ReturnType<typeof getSalesOrder>>[] = [];
  for (const id of unique) out.push(await getSalesOrder(actor, id));
  await db.$transaction(async (tx) => {
    for (const o of out) await writeAudit(tx, { actorId: actor.id, action: 'sales_order.export', entityType: 'order', entityId: o.id, after: { format, batchSize: out.length } });
  });
  return out;
}

export type SalesOrderForDoc = Awaited<ReturnType<typeof getSalesOrder>>;
