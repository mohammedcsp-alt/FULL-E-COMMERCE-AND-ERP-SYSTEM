import 'server-only';
import { Prisma, type DeliveryNoteStatus } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { baghdadDayKey } from '@/lib/time';
import { newPublicId } from '@/lib/public-id';

/**
 * Delivery notifications (04-Delivery-Notifications).
 *
 * Operational dispatch documents that reference an original sales order. They never create a sales order, never
 * move stock, never issue invoices and never create financial entries. Stock leaves the warehouse only at handover
 * (fulfilment service). Invoices are issued at handover, as approved.
 *
 * Workflow: DRAFT -> PREPARATION -> COUNTING_PENDING -> COUNTING -> ISSUED. Any open note can be trashed and restored;
 * an ISSUED note can be cancelled with a reason, which releases its quantities. Backward moves are not allowed.
 *
 * Quantities: each line takes part of the order item's remaining quantity. Remaining = ordered quantity minus issued
 * quantities minus quantities on open notes. Prepared quantities may not exceed the active stock reservation for the
 * order, so the note cannot promise stock that is not reserved. Partial issue is allowed only with a reason.
 */

export const OPEN_STATUSES = ['DRAFT', 'PREPARATION', 'COUNTING_PENDING', 'COUNTING'] as const;
const NEXT: Record<DeliveryNoteStatus, DeliveryNoteStatus[]> = {
  DRAFT: ['PREPARATION'],
  PREPARATION: ['COUNTING_PENDING'],
  COUNTING_PENDING: ['COUNTING'],
  COUNTING: ['ISSUED'],
  ISSUED: [],
  CANCELLED: [],
};
export const STATUS_LABELS: Record<DeliveryNoteStatus, { ar: string; en: string }> = {
  DRAFT: { ar: 'مسودة', en: 'Draft' },
  PREPARATION: { ar: 'مرحلة التجهيز', en: 'Preparation' },
  COUNTING_PENDING: { ar: 'الى مرحلة الجرد', en: 'To counting' },
  COUNTING: { ar: 'بدء الجرد', en: 'Counting' },
  ISSUED: { ar: 'صادر', en: 'Issued' },
  CANCELLED: { ar: 'ملغى', en: 'Cancelled' },
};

export type DeliveryLineInput = { sku: string; qty: number };
export type DeliveryNoteLine = { sku: string; title: string; qty: number };
export type NoteLineInput = { orderItemId: string; requestedQty: number; lineNote?: string | null };

export function parseDeliveryLines(raw: unknown): DeliveryNoteLine[] {
  return Array.isArray(raw) ? (raw as DeliveryNoteLine[]) : [];
}

const LIVE_RESERVATION = ['ACTIVE', 'EXTENDED'] as const;
const reasonOk = (r: string | null | undefined) => (r ?? '').trim().length >= 3;

function requireManage(actor: CurrentUser) {
  if (!actor.permissions.has(PERMISSIONS.DELIVERY_NOTE_MANAGE)) throw errors.forbidden();
}
function requireView(actor: CurrentUser) {
  if (!actor.permissions.has(PERMISSIONS.DELIVERY_NOTE_VIEW)) throw errors.forbidden();
}

async function nextDeliveryNoteNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('delivery_note_seq') AS n`;
  return `DN-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

/** Latest issued invoice for the order, used only as a reference. */
async function invoiceReference(tx: Tx | typeof db, orderId: string): Promise<string | null> {
  const inv = await tx.salesInvoice.findFirst({ where: { orderId, status: 'ISSUED' }, orderBy: { revision: 'desc' }, select: { id: true } });
  return inv?.id ?? null;
}

/**
 * Remaining quantity per order item, after issued quantities and open notes. Legacy issued notes (JSON lines only)
 * are counted by SKU. excludeNoteId lets an edit or issue ignore its own reservation of quantity.
 */
export async function remainingForOrder(tx: Tx | typeof db, orderId: string, excludeNoteId?: string) {
  const items = await tx.orderItem.findMany({
    where: { orderId },
    select: { id: true, skuId: true, skuSnapshot: true, titleSnapshot: true, qty: true },
    orderBy: { createdAt: 'asc' },
  });
  const notes = await tx.deliveryNote.findMany({
    where: { orderId, status: { not: 'CANCELLED' }, ...(excludeNoteId ? { id: { not: excludeNoteId } } : {}) },
    select: { status: true, lines: true, rows: { select: { orderItemId: true, requestedQty: true, countedQty: true } } },
  });
  const consumed = new Map<string, number>();
  const add = (k: string, n: number) => consumed.set(k, (consumed.get(k) ?? 0) + n);
  for (const n of notes) {
    if (n.rows.length > 0) {
      for (const r of n.rows) add(r.orderItemId, n.status === 'ISSUED' ? (r.countedQty ?? 0) : r.requestedQty);
    } else if (n.status === 'ISSUED') {
      for (const l of parseDeliveryLines(n.lines)) {
        const item = items.find((i) => i.skuId === l.sku || i.skuSnapshot === l.sku);
        if (item) add(item.id, l.qty);
      }
    }
  }
  const reserved = await tx.inventoryReservation.groupBy({
    by: ['skuId'],
    where: { orderId, status: { in: [...LIVE_RESERVATION] } },
    _sum: { qty: true },
  });
  const reservedBySku = new Map(reserved.map((r) => [r.skuId, r._sum.qty ?? 0]));
  return items.map((i) => {
    const used = consumed.get(i.id) ?? 0;
    return {
      orderItemId: i.id,
      skuId: i.skuId,
      sku: i.skuSnapshot,
      title: i.titleSnapshot,
      orderedQty: i.qty,
      remainingQty: Math.max(0, i.qty - used),
      reservedQty: reservedBySku.get(i.skuId) ?? 0,
    };
  });
}

async function eligibleOrderOrThrow(tx: Tx, orderId: string) {
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, orderNumber: true, status: true, archivedAt: true, salesChannel: true, addressSnapshot: true, customerId: true, fulfillmentJob: { select: { status: true } } },
  });
  if (!order) throw errors.notFound('Sales order not found');
  if (order.archivedAt) throw errors.conflict('This sales order is in the trash. Restore it first.');
  if (order.status !== 'SUBMITTED') throw errors.conflict('Delivery notifications can be created only for an issued sales order');
  if (order.fulfillmentJob?.status === 'HANDED_OVER') throw errors.conflict('This order has already been handed over to the courier');
  return order;
}

/** Validates requested lines against remaining quantities. Duplicate order items are refused. */
function checkRequested(lines: NoteLineInput[], remaining: Awaited<ReturnType<typeof remainingForOrder>>) {
  const seen = new Set<string>();
  return lines.map((l) => {
    if (seen.has(l.orderItemId)) throw errors.validation('Each product can appear once per delivery notification');
    seen.add(l.orderItemId);
    const src = remaining.find((r) => r.orderItemId === l.orderItemId);
    if (!src) throw errors.validation('A line does not belong to this sales order');
    if (!Number.isInteger(l.requestedQty) || l.requestedQty < 1) throw errors.validation(`Quantity for ${src.sku} must be a whole number of at least 1`);
    if (l.requestedQty > src.remainingQty) throw errors.validation(`Only ${src.remainingQty} of ${src.sku} remain to deliver`);
    return { ...src, requestedQty: l.requestedQty, lineNote: l.lineNote?.trim() ? l.lineNote.trim().slice(0, 300) : null };
  });
}

/** Creates a draft. With no lines, every remaining quantity of the order is pre-filled (automatic creation on request). */
export async function createDeliveryNoteDraft(
  actor: CurrentUser,
  input: { orderId: string; lines?: NoteLineInput[]; deliveryDate?: string | null; generalNote?: string | null; warehouseCode?: string | null },
) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    const order = await eligibleOrderOrThrow(tx, input.orderId);
    const remaining = await remainingForOrder(tx, order.id);
    const requested = input.lines && input.lines.length > 0
      ? checkRequested(input.lines, remaining)
      : remaining.filter((r) => r.remainingQty > 0).map((r) => ({ ...r, requestedQty: r.remainingQty, lineNote: null }));
    if (requested.length === 0) throw errors.conflict('Everything on this sales order is already on delivery notifications');
    const deliveryDate = input.deliveryDate ? new Date(`${input.deliveryDate}T00:00:00.000Z`) : null;
    const note = await tx.deliveryNote.create({
      data: {
        deliveryNoteNumber: await nextDeliveryNoteNumber(tx),
        publicId: newPublicId(),
        orderId: order.id,
        invoiceId: await invoiceReference(tx, order.id),
        status: 'DRAFT',
        warehouseCode: (input.warehouseCode ?? 'MAIN').trim().slice(0, 20) || 'MAIN',
        salesChannel: order.salesChannel,
        issueDate: new Date(`${baghdadDayKey()}T00:00:00.000Z`),
        deliveryDate,
        recipient: (order.addressSnapshot ?? {}) as Prisma.InputJsonValue,
        note: input.generalNote?.trim() ? input.generalNote.trim().slice(0, 1000) : null,
        createdById: actor.id,
        rows: {
          create: requested.map((r, i) => ({
            orderItemId: r.orderItemId,
            skuId: r.skuId,
            sku: r.sku,
            title: r.title,
            position: i + 1,
            requestedQty: r.requestedQty,
            lineNote: r.lineNote,
          })),
        },
      },
    });
    await tx.deliveryNoteEvent.create({ data: { deliveryNoteId: note.id, fromStatus: null, toStatus: 'DRAFT', actorId: actor.id } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'delivery_note.create',
      entityType: 'delivery_note',
      entityId: note.id,
      after: { orderId: order.id, orderNumber: order.orderNumber, lines: requested.length, units: requested.reduce((a, r) => a + r.requestedQty, 0) },
    });
    return { id: note.id, deliveryNoteNumber: note.deliveryNoteNumber, status: note.status };
  });
}

/** Edits a draft's header and lines. Once a note leaves DRAFT it is changed through the workflow actions. */
export async function updateDeliveryNoteDraft(
  actor: CurrentUser,
  id: string,
  input: { lines: NoteLineInput[]; deliveryDate?: string | null; generalNote?: string | null; warehouseCode?: string | null },
) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    const current = await tx.deliveryNote.findUnique({ where: { id }, select: { id: true, orderId: true, status: true, archivedAt: true, deliveryNoteNumber: true } });
    if (!current) throw errors.notFound('Delivery notification not found');
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${current.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "delivery_notes" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const note = await tx.deliveryNote.findUniqueOrThrow({ where: { id } });
    if (note.status !== 'DRAFT') throw errors.conflict('Only a draft can be edited. Use the workflow actions for this notification.');
    if (note.archivedAt) throw errors.conflict('Restore the notification from the trash before editing it');
    const order = await tx.order.findUniqueOrThrow({ where: { id: note.orderId }, select: { status: true, archivedAt: true } });
    if (order.status !== 'SUBMITTED' || order.archivedAt) throw errors.conflict('The sales order is no longer open for delivery');
    // Remaining excludes this draft's own lines, so the edit is checked against what is really left.
    const remaining = await remainingForOrder(tx, note.orderId, id);
    const requested = checkRequested(input.lines, remaining);
    if (requested.length === 0) throw errors.validation('Add at least one line');
    const before = await tx.deliveryNoteLine.findMany({ where: { deliveryNoteId: id }, select: { sku: true, requestedQty: true } });
    await tx.deliveryNoteLine.deleteMany({ where: { deliveryNoteId: id } });
    await tx.deliveryNote.update({
      where: { id },
      data: {
        warehouseCode: (input.warehouseCode ?? note.warehouseCode).trim().slice(0, 20) || note.warehouseCode,
        deliveryDate: input.deliveryDate ? new Date(`${input.deliveryDate}T00:00:00.000Z`) : null,
        note: input.generalNote?.trim() ? input.generalNote.trim().slice(0, 1000) : null,
        version: { increment: 1 },
        rows: {
          create: requested.map((r, i) => ({
            orderItemId: r.orderItemId,
            skuId: r.skuId,
            sku: r.sku,
            title: r.title,
            position: i + 1,
            requestedQty: r.requestedQty,
            lineNote: r.lineNote,
          })),
        },
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'delivery_note.update',
      entityType: 'delivery_note',
      entityId: id,
      before: { lines: before.map((b) => ({ sku: b.sku, qty: b.requestedQty })) },
      after: { lines: requested.map((r) => ({ sku: r.sku, qty: r.requestedQty })) },
    });
    return { id, deliveryNoteNumber: current.deliveryNoteNumber };
  });
}

/** Moves a note one step forward. Idempotent: asking for the current status again returns it unchanged. */
export async function transitionDeliveryNote(
  actor: CurrentUser,
  id: string,
  to: DeliveryNoteStatus,
  input: { reason?: string | null; assigneeId?: string | null } = {},
) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    const head = await tx.deliveryNote.findUnique({ where: { id }, select: { orderId: true } });
    if (!head) throw errors.notFound('Delivery notification not found');
    // Lock order first, then the note (same order as creation), so concurrent issues cannot double-count quantity.
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${head.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "delivery_notes" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const note = await tx.deliveryNote.findUniqueOrThrow({ where: { id }, include: { rows: { orderBy: { position: 'asc' } } } });
    if (note.status === to) return { note, replayed: true };
    if (!NEXT[note.status].includes(to)) throw errors.conflict(`A ${STATUS_LABELS[note.status].en.toLowerCase()} notification cannot move to ${STATUS_LABELS[to].en.toLowerCase()}`);
    if (note.archivedAt) throw errors.conflict('Restore the notification from the trash before moving it');
    if (note.rows.length === 0) throw errors.validation('Add at least one line before moving this notification');

    const data: Prisma.DeliveryNoteUpdateInput = { status: to, statusChangedAt: new Date(), version: { increment: 1 } };
    let partial = false;

    if (to === 'PREPARATION') {
      if (input.assigneeId) data.assignedTo = { connect: { id: await staffIdOrThrow(tx, input.assigneeId) } };
    } else if (to === 'COUNTING_PENDING') {
      const missing = note.rows.filter((r) => r.preparedQty === null);
      if (missing.length) throw errors.validation(`Enter the prepared quantity for every line (${missing.map((r) => r.sku).join(', ')})`);
    } else if (to === 'COUNTING') {
      data.assignedTo = { connect: { id: input.assigneeId ? await staffIdOrThrow(tx, input.assigneeId) : actor.id } };
    } else if (to === 'ISSUED') {
      const uncounted = note.rows.filter((r) => r.countedQty === null);
      if (uncounted.length) throw errors.validation(`Count every line before issuing (${uncounted.map((r) => r.sku).join(', ')})`);
      const issuedUnits = note.rows.reduce((a, r) => a + (r.countedQty ?? 0), 0);
      if (issuedUnits === 0) throw errors.validation('Nothing was counted. Cancel the notification instead.');
      partial = note.rows.some((r) => (r.countedQty ?? 0) < r.requestedQty);
      if (partial && !reasonOk(input.reason)) throw errors.validation('A partial issue needs a reason (at least 3 characters)');
      // Re-check remaining with this note excluded: another note may have taken the quantity meanwhile.
      const remaining = await remainingForOrder(tx, note.orderId, id);
      for (const r of note.rows) {
        const src = remaining.find((x) => x.orderItemId === r.orderItemId);
        if (!src || (r.countedQty ?? 0) > src.remainingQty) throw errors.conflict(`Only ${src?.remainingQty ?? 0} of ${r.sku} remain to deliver. Edit the notification.`);
      }
      const issueDay = new Date(`${baghdadDayKey()}T00:00:00.000Z`);
      const invoiceId = await invoiceReference(tx, note.orderId);
      Object.assign(data, {
        issuedAt: new Date(),
        issuedBy: { connect: { id: actor.id } },
        issueDate: issueDay,
        invoice: invoiceId ? { connect: { id: invoiceId } } : { disconnect: true },
        lines: note.rows
          .filter((r) => (r.countedQty ?? 0) > 0)
          .map((r) => ({ sku: r.sku, title: r.title, qty: r.countedQty ?? 0 })) as unknown as Prisma.InputJsonValue,
        ...(partial ? { note: `${note.note ? note.note + ' · ' : ''}Partial issue: ${input.reason!.trim()}`.slice(0, 1000) } : {}),
      });
    }

    const updated = await tx.deliveryNote.update({ where: { id }, data });
    await tx.deliveryNoteEvent.create({
      data: { deliveryNoteId: id, fromStatus: note.status, toStatus: to, actorId: actor.id, reason: input.reason?.trim() ? input.reason.trim().slice(0, 500) : null },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'delivery_note.transition',
      entityType: 'delivery_note',
      entityId: id,
      before: { status: note.status },
      after: { status: to, partial, assignee: input.assigneeId ?? null },
      reason: input.reason?.trim() || null,
    });
    return { note: updated, replayed: false };
  });
}

async function staffIdOrThrow(tx: Tx, id: string): Promise<string> {
  const u = await tx.user.findUnique({ where: { id }, select: { id: true, userType: true, status: true, deletedAt: true } });
  if (!u || u.userType === 'CUSTOMER' || u.status !== 'ACTIVE' || u.deletedAt) throw errors.validation('Assign an active staff member');
  return u.id;
}

/**
 * Sets prepared quantities (PREPARATION) or counted quantities (COUNTING). Prepared quantity may not exceed the active
 * reservation for the product, so a note never promises stock that is not reserved. Counting may reduce, never increase.
 */
export async function updateDeliveryNoteQuantities(
  actor: CurrentUser,
  id: string,
  lines: Array<{ id: string; preparedQty?: number; countedQty?: number; lineNote?: string | null }>,
) {
  requireManage(actor);
  return db.$transaction(async (tx) => {
    const head = await tx.deliveryNote.findUnique({ where: { id }, select: { orderId: true } });
    if (!head) throw errors.notFound('Delivery notification not found');
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${head.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "delivery_notes" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const note = await tx.deliveryNote.findUniqueOrThrow({ where: { id }, include: { rows: true } });
    if (note.archivedAt) throw errors.conflict('Restore the notification from the trash before changing quantities');
    if (note.status !== 'PREPARATION' && note.status !== 'COUNTING') throw errors.conflict('Quantities can be changed only during preparation or counting');
    const reserved = await tx.inventoryReservation.groupBy({ by: ['skuId'], where: { orderId: note.orderId, status: { in: [...LIVE_RESERVATION] } }, _sum: { qty: true } });
    const reservedBySku = new Map(reserved.map((r) => [r.skuId, r._sum.qty ?? 0]));
    const before: Array<{ sku: string; field: string; qty: number | null }> = [];
    for (const patch of lines) {
      const row = note.rows.find((r) => r.id === patch.id);
      if (!row) throw errors.validation('A line does not belong to this notification');
      const data: Prisma.DeliveryNoteLineUpdateInput = {};
      if (note.status === 'PREPARATION' && patch.preparedQty !== undefined) {
        if (!Number.isInteger(patch.preparedQty) || patch.preparedQty < 0 || patch.preparedQty > row.requestedQty) throw errors.validation(`Prepared quantity for ${row.sku} must be from 0 to ${row.requestedQty}`);
        const reservedNow = reservedBySku.get(row.skuId) ?? 0;
        if (patch.preparedQty > reservedNow) throw errors.stockChanged(`Only ${reservedNow} of ${row.sku} are reserved for this order`, { sku: row.sku, reserved: reservedNow });
        before.push({ sku: row.sku, field: 'preparedQty', qty: row.preparedQty });
        data.preparedQty = patch.preparedQty;
      }
      if (note.status === 'COUNTING' && patch.countedQty !== undefined) {
        const cap = row.preparedQty ?? row.requestedQty;
        if (!Number.isInteger(patch.countedQty) || patch.countedQty < 0 || patch.countedQty > cap) throw errors.validation(`Counted quantity for ${row.sku} must be from 0 to ${cap}`);
        before.push({ sku: row.sku, field: 'countedQty', qty: row.countedQty });
        data.countedQty = patch.countedQty;
      }
      if (patch.lineNote !== undefined) data.lineNote = patch.lineNote?.trim() ? patch.lineNote.trim().slice(0, 300) : null;
      if (Object.keys(data).length) await tx.deliveryNoteLine.update({ where: { id: row.id }, data });
    }
    await tx.deliveryNote.update({ where: { id }, data: { version: { increment: 1 } } });
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.quantities', entityType: 'delivery_note', entityId: id, before: { changes: before }, after: { status: note.status, lines: lines.length } });
    return { id };
  });
}

/** Cancels an issued note with a reason. Its quantities return to the order automatically (derived from notes). */
export async function cancelDeliveryNote(actor: CurrentUser, id: string, reason: string) {
  requireManage(actor);
  const why = reason.trim();
  if (why.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return db.$transaction(async (tx) => {
    const head = await tx.deliveryNote.findUnique({ where: { id }, select: { orderId: true } });
    if (!head) throw errors.notFound('Delivery notification not found');
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${head.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "delivery_notes" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const dn = await tx.deliveryNote.findUniqueOrThrow({ where: { id } });
    if (dn.status !== 'ISSUED') throw errors.conflict('Only an issued delivery notification can be cancelled. Open notifications can be moved to the trash.');
    const updated = await tx.deliveryNote.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: why, statusChangedAt: new Date(), version: { increment: 1 } } });
    await tx.deliveryNoteEvent.create({ data: { deliveryNoteId: id, fromStatus: 'ISSUED', toStatus: 'CANCELLED', actorId: actor.id, reason: why } });
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.cancelled', entityType: 'delivery_note', entityId: id, after: { status: 'CANCELLED' }, reason: why });
    return updated;
  });
}

/** Moves open notes to the trash (archived), or restores them. Issued and cancelled notes are never trashed. */
export async function setDeliveryNoteArchived(actor: CurrentUser, ids: string[], archived: boolean): Promise<{ changed: number; skipped: number }> {
  requireManage(actor);
  let changed = 0;
  let skipped = 0;
  for (const id of ids) {
    const r = await db.$transaction(async (tx) => {
      const note = await tx.deliveryNote.findUnique({ where: { id }, select: { id: true, status: true, archivedAt: true, orderId: true } });
      if (!note) return 'skip';
      if (archived && !(OPEN_STATUSES as readonly string[]).includes(note.status)) return 'skip';
      if (archived === (note.archivedAt !== null)) return 'skip';
      await tx.$queryRaw`SELECT "id" FROM "delivery_notes" WHERE "id" = ${id}::uuid FOR UPDATE`;
      await tx.deliveryNote.update({ where: { id }, data: { archivedAt: archived ? new Date() : null, version: { increment: 1 } } });
      await writeAudit(tx, { actorId: actor.id, action: archived ? 'delivery_note.trash' : 'delivery_note.restore', entityType: 'delivery_note', entityId: id, after: { archived } });
      return 'ok';
    });
    if (r === 'ok') changed++;
    else skipped++;
  }
  return { changed, skipped };
}

/** Quick issue (kept for the existing dispatch API): creates and issues in one transaction, for a fully counted note. */
export async function issueDeliveryNote(actor: CurrentUser, input: { orderId: string; lines: DeliveryLineInput[]; courierName?: string; note?: string }) {
  requireManage(actor);
  if (input.lines.length === 0) throw errors.validation('Add at least one line');
  return db.$transaction(async (tx) => {
    const order = await eligibleOrderOrThrow(tx, input.orderId);
    const remaining = await remainingForOrder(tx, order.id);
    const seen = new Set<string>();
    const rows = input.lines.map((l, i) => {
      if (seen.has(l.sku)) throw errors.validation(`Line ${l.sku} appears twice`);
      seen.add(l.sku);
      const src = remaining.find((r) => r.sku === l.sku);
      if (!src) throw errors.validation(`${l.sku} is not on this sales order`);
      if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > src.remainingQty) throw errors.validation(`Only ${src.remainingQty} unit(s) of ${l.sku} remain to deliver`);
      return { orderItemId: src.orderItemId, skuId: src.skuId, sku: src.sku, title: src.title, position: i + 1, requestedQty: l.qty, preparedQty: l.qty, countedQty: l.qty };
    });
    const note = await tx.deliveryNote.create({
      data: {
        deliveryNoteNumber: await nextDeliveryNoteNumber(tx),
        publicId: newPublicId(),
        orderId: order.id,
        invoiceId: await invoiceReference(tx, order.id),
        status: 'ISSUED',
        salesChannel: order.salesChannel,
        issueDate: new Date(`${baghdadDayKey()}T00:00:00.000Z`),
        lines: rows.map((r) => ({ sku: r.sku, title: r.title, qty: r.countedQty })) as unknown as Prisma.InputJsonValue,
        recipient: (order.addressSnapshot ?? {}) as Prisma.InputJsonValue,
        courierName: input.courierName?.trim() || null,
        note: input.note?.trim() || null,
        issuedAt: new Date(),
        issuedById: actor.id,
        createdById: actor.id,
        rows: { create: rows },
      },
    });
    await tx.deliveryNoteEvent.create({ data: { deliveryNoteId: note.id, fromStatus: null, toStatus: 'ISSUED', actorId: actor.id } });
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.issued', entityType: 'delivery_note', entityId: note.id, after: { orderId: order.id, lines: rows.length } });
    return note;
  });
}

/** Counts one printed copy. Printing never changes stock, status or money. */
export async function recordDeliveryNotePrint(actor: CurrentUser, id: string): Promise<number> {
  requireView(actor);
  return db.$transaction(async (tx) => {
    const dn = await tx.deliveryNote.findUnique({ where: { id }, select: { id: true } });
    if (!dn) throw errors.notFound('Delivery notification not found');
    const row = await tx.deliveryNote.update({ where: { id }, data: { printCount: { increment: 1 } }, select: { printCount: true } });
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.print', entityType: 'delivery_note', entityId: id, after: { printCount: row.printCount } });
    return row.printCount;
  });
}

export const DN_SORT_KEYS = ['deliveryNoteNumber', 'orderNumber', 'issueDate', 'deliveryDate', 'status', 'lineCount', 'customerName', 'createdAt'] as const;
export type DnSortKey = (typeof DN_SORT_KEYS)[number];

export type DnListInput = {
  q: string;
  statuses: DeliveryNoteStatus[];
  view: 'active' | 'trash';
  channel: string;
  customerId: string;
  dateField: 'issue' | 'delivery';
  from: string;
  to: string;
  sort: DnSortKey;
  dir: 'asc' | 'desc';
  page: number;
  pageSize: number;
};

function listWhere(input: DnListInput): Prisma.DeliveryNoteWhereInput {
  const and: Prisma.DeliveryNoteWhereInput[] = [input.view === 'trash' ? { archivedAt: { not: null } } : { archivedAt: null }];
  if (input.statuses.length) and.push({ status: { in: input.statuses } });
  if (input.channel) and.push({ salesChannel: input.channel });
  if (input.customerId) and.push({ order: { customerId: input.customerId } });
  const dateCol = input.dateField === 'delivery' ? 'deliveryDate' : 'issueDate';
  if (input.from) and.push({ [dateCol]: { gte: new Date(`${input.from}T00:00:00.000Z`) } });
  if (input.to) and.push({ [dateCol]: { lte: new Date(`${input.to}T00:00:00.000Z`) } });
  const term = input.q.trim();
  if (term) {
    and.push({
      OR: [
        { deliveryNoteNumber: { contains: term, mode: 'insensitive' } },
        { order: { orderNumber: { contains: term, mode: 'insensitive' } } },
        { order: { customer: { phone: { contains: term } } } },
        { invoice: { invoiceNumber: { contains: term, mode: 'insensitive' } } },
      ],
    });
  }
  return { AND: and };
}

function orderBy(input: DnListInput): Prisma.DeliveryNoteOrderByWithRelationInput[] {
  const d = input.dir;
  switch (input.sort) {
    case 'orderNumber': return [{ order: { orderNumber: d } }, { id: 'asc' }];
    case 'issueDate': return [{ issueDate: d }, { id: 'asc' }];
    case 'deliveryDate': return [{ deliveryDate: d }, { id: 'asc' }];
    case 'status': return [{ status: d }, { id: 'asc' }];
    case 'createdAt': return [{ createdAt: d }, { id: 'asc' }];
    default: return [{ deliveryNoteNumber: d }];
  }
}

export async function listDeliveryNotes(actor: CurrentUser, input: DnListInput) {
  requireView(actor);
  const where = listWhere(input);
  const [rows, total, counts] = await Promise.all([
    db.deliveryNote.findMany({
      where,
      orderBy: orderBy(input),
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: {
        order: { select: { orderNumber: true, customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } } } },
        invoice: { select: { invoiceNumber: true } },
        assignedTo: { select: { phone: true } },
        rows: { select: { id: true } },
      },
    }),
    db.deliveryNote.count({ where }),
    db.deliveryNote.groupBy({
      by: ['status', 'archivedAt'],
      _count: { _all: true },
    }),
  ]);
  const statusCounts: Record<string, number> = {};
  let trash = 0;
  for (const c of counts) {
    if (c.archivedAt) trash += c._count._all;
    else statusCounts[c.status] = (statusCounts[c.status] ?? 0) + c._count._all;
  }
  return {
    total,
    counters: { byStatus: statusCounts, trash },
    items: rows.map((d) => ({
      id: d.id,
      publicId: d.publicId,
      deliveryNoteNumber: d.deliveryNoteNumber,
      status: d.status,
      orderId: d.orderId,
      orderNumber: d.order.orderNumber,
      invoiceNumber: d.invoice?.invoiceNumber ?? null,
      customerName: d.order.customer.customerProfile?.legalName ?? d.order.customer.customerProfile?.displayName ?? null,
      customerPhone: d.order.customer.phone,
      lineCount: d.rows.length || parseDeliveryLines(d.lines).length,
      salesChannel: d.salesChannel,
      issueDate: d.issueDate,
      deliveryDate: d.deliveryDate,
      assignee: d.assignedTo?.phone ?? null,
      createdAt: d.createdAt,
      archivedAt: d.archivedAt,
      courierName: d.courierName,
      issuedAt: d.issuedAt,
    })),
  };
}

export async function getDeliveryNote(actor: CurrentUser, id: string) {
  requireView(actor);
  const d = await db.deliveryNote.findUnique({
    where: { id },
    include: {
      order: {
        select: {
          id: true, orderNumber: true, status: true, salesChannel: true, shippingFee: true, customerId: true,
          customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } },
          fulfillmentJob: { select: { status: true, prepDocumentNo: true } },
          items: { select: { id: true, qty: true } },
        },
      },
      invoice: { select: { id: true, invoiceNumber: true } },
      assignedTo: { select: { id: true, phone: true } },
      issuedBy: { select: { phone: true } },
      createdBy: { select: { phone: true } },
      rows: { orderBy: { position: 'asc' } },
      events: { orderBy: { occurredAt: 'desc' } },
    },
  });
  if (!d) throw errors.notFound('Delivery notification not found');
  const remaining = await remainingForOrder(db, d.orderId, d.id);
  const actorIds = [...new Set(d.events.map((e) => e.actorId).filter((x): x is string => !!x))];
  const phones = new Map((await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, phone: true } })).map((u) => [u.id, u.phone]));
  const lineRows = d.rows.map((r) => {
    const rem = remaining.find((x) => x.orderItemId === r.orderItemId);
    const orderedQty = d.order.items.find((i) => i.id === r.orderItemId)?.qty ?? r.requestedQty;
    return {
      id: r.id,
      orderItemId: r.orderItemId,
      sku: r.sku,
      title: r.title,
      orderedQty,
      requestedQty: r.requestedQty,
      preparedQty: r.preparedQty,
      countedQty: r.countedQty,
      pendingQty: Math.max(0, r.requestedQty - (r.preparedQty ?? 0)),
      reservedQty: rem?.reservedQty ?? 0,
      lineNote: r.lineNote,
      warehouseCode: d.warehouseCode,
    };
  });
  return {
    id: d.id,
    publicId: d.publicId,
    deliveryNoteNumber: d.deliveryNoteNumber,
    status: d.status,
    statusLabel: STATUS_LABELS[d.status],
    warehouseCode: d.warehouseCode,
    salesChannel: d.salesChannel,
    issueDate: d.issueDate,
    deliveryDate: d.deliveryDate,
    note: d.note,
    courierName: d.courierName,
    recipient: d.recipient,
    lines: d.status === 'ISSUED' || d.status === 'CANCELLED' ? parseDeliveryLines(d.lines) : lineRows.map((l) => ({ sku: l.sku, title: l.title, qty: l.countedQty ?? l.requestedQty })),
    rows: lineRows,
    printCount: d.printCount,
    issuedAt: d.issuedAt,
    cancelledAt: d.cancelledAt,
    cancelReason: d.cancelReason,
    archivedAt: d.archivedAt,
    version: d.version,
    assignedTo: d.assignedTo ? { id: d.assignedTo.id, phone: d.assignedTo.phone } : null,
    createdBy: d.createdBy?.phone ?? null,
    issuedBy: d.issuedBy?.phone ?? null,
    invoice: d.invoice,
    fulfillment: d.order.fulfillmentJob ? { status: d.order.fulfillmentJob.status, documentNo: d.order.fulfillmentJob.prepDocumentNo } : null,
    order: {
      id: d.order.id,
      orderNumber: d.order.orderNumber,
      status: d.order.status,
      customerName: d.order.customer.customerProfile?.legalName ?? d.order.customer.customerProfile?.displayName ?? null,
      customerPhone: d.order.customer.phone,
    },
    events: d.events.map((e) => ({ fromStatus: e.fromStatus, toStatus: e.toStatus, reason: e.reason, occurredAt: e.occurredAt, actorPhone: e.actorId ? phones.get(e.actorId) ?? null : null })),
    timelineStatus: STATUS_LABELS,
    allowedNext: NEXT[d.status],
  };
}

/** Sales orders that can take a delivery notification now: issued, not trashed, with remaining quantity. */
export async function listEligibleOrders(actor: CurrentUser, q: string) {
  requireView(actor);
  const term = q.trim();
  const orders = await db.order.findMany({
    where: {
      status: 'SUBMITTED',
      archivedAt: null,
      AND: [
        { OR: [{ fulfillmentJob: null }, { fulfillmentJob: { status: { not: 'HANDED_OVER' } } }] },
        ...(term ? [{ OR: [{ orderNumber: { contains: term, mode: 'insensitive' as const } }, { customer: { phone: { contains: term } } }] }] : []),
      ],
    },
    orderBy: { issuedAt: 'desc' },
    take: 50,
    select: { id: true, orderNumber: true, salesChannel: true, customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } } },
  });
  const out = [];
  for (const o of orders) {
    const rem = await remainingForOrder(db, o.id);
    const open = rem.filter((r) => r.remainingQty > 0);
    if (open.length === 0) continue;
    out.push({
      id: o.id,
      orderNumber: o.orderNumber,
      salesChannel: o.salesChannel,
      customerName: o.customer.customerProfile?.legalName ?? o.customer.customerProfile?.displayName ?? null,
      customerPhone: o.customer.phone,
      openLines: open.length,
      openUnits: open.reduce((a, r) => a + r.remainingQty, 0),
    });
  }
  return out;
}

/** Staff members who can be assigned to a stage. */
export async function listAssignableStaff() {
  const users = await db.user.findMany({
    where: { userType: { not: 'CUSTOMER' }, status: 'ACTIVE', deletedAt: null },
    select: { id: true, phone: true },
    orderBy: { phone: 'asc' },
    take: 200,
  });
  return users;
}

/** Remaining-quantity read model for the create form (one order). */
export async function getOrderRemaining(actor: CurrentUser, orderId: string, excludeNoteId?: string) {
  requireView(actor);
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true, status: true, archivedAt: true, salesChannel: true, customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } }, addressSnapshot: true } });
  if (!order) throw errors.notFound('Sales order not found');
  const lines = await remainingForOrder(db, order.id, excludeNoteId);
  const invoice = await db.salesInvoice.findFirst({ where: { orderId: order.id, status: 'ISSUED' }, orderBy: { revision: 'desc' }, select: { invoiceNumber: true } });
  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      eligible: order.status === 'SUBMITTED' && !order.archivedAt,
      salesChannel: order.salesChannel,
      customerName: order.customer.customerProfile?.legalName ?? order.customer.customerProfile?.displayName ?? null,
      customerPhone: order.customer.phone,
      address: order.addressSnapshot,
      invoiceNumber: invoice?.invoiceNumber ?? null,
    },
    lines,
  };
}
