import 'server-only';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';

/**
 * Delivery Notes (V3.4, SAL-05 dispatch). A dispatch document for physical goods. It carries quantities and recipient only,
 * never prices. Quantities are limited to the latest ISSUED invoice revision minus quantities already on ISSUED notes, so a
 * note can never ship more than was invoiced. Notes are never edited; a mistaken note is cancelled and a new one issued.
 * Issuing a note does not change stock, invoices, or money.
 */

export type DeliveryLineInput = { sku: string; qty: number };
export type DeliveryNoteLine = { sku: string; title: string; qty: number };

type InvoiceLine = { sku: string; title: string; qty: number };

export function parseDeliveryLines(raw: unknown): DeliveryNoteLine[] {
  return Array.isArray(raw) ? (raw as DeliveryNoteLine[]) : [];
}

/** Latest ISSUED invoice for an order, with remaining quantities after ISSUED delivery notes. */
async function remainingForOrder(tx: Tx | typeof db, orderId: string) {
  const invoice = await tx.salesInvoice.findFirst({ where: { orderId, status: 'ISSUED' }, orderBy: { revision: 'desc' } });
  if (!invoice) return null;
  const notes = await tx.deliveryNote.findMany({ where: { orderId, status: 'ISSUED' }, select: { lines: true } });
  const issued = new Map<string, number>();
  for (const n of notes) {
    for (const l of parseDeliveryLines(n.lines)) issued.set(l.sku, (issued.get(l.sku) ?? 0) + l.qty);
  }
  const lines = ((invoice.lines as unknown as InvoiceLine[]) ?? []).map((l) => {
    const already = issued.get(l.sku) ?? 0;
    return { sku: l.sku, title: l.title, invoicedQty: l.qty, issuedQty: already, remainingQty: Math.max(0, l.qty - already) };
  });
  return { invoice: { id: invoice.id, invoiceNumber: invoice.invoiceNumber, revision: invoice.revision }, lines };
}

async function nextDeliveryNoteNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('delivery_note_seq') AS n`;
  return `DN-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

/** Read model for the "new delivery note" form: remaining quantities per SKU. */
export async function getDeliveryContext(orderId: string) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true, status: true, addressSnapshot: true } });
  if (!order) throw errors.notFound('Order not found');
  const remaining = await remainingForOrder(db, orderId);
  return {
    order: { id: order.id, orderNumber: order.orderNumber, status: order.status },
    invoice: remaining?.invoice ?? null,
    lines: remaining?.lines ?? [],
    recipient: order.addressSnapshot,
  };
}

export async function issueDeliveryNote(
  actor: CurrentUser,
  input: { orderId: string; lines: DeliveryLineInput[]; courierName?: string; note?: string },
) {
  if (!actor.permissions.has(PERMISSIONS.DELIVERY_NOTE_MANAGE)) throw errors.forbidden();
  if (input.lines.length === 0) throw errors.validation('Add at least one line');
  const courierName = input.courierName?.trim() || null;
  const note = input.note?.trim() || null;

  return db.$transaction(async (tx) => {
    // Serialise dispatch documents per order so two people cannot both issue the same remaining quantity.
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${input.orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, status: true, addressSnapshot: true } });
    if (!order) throw errors.notFound('Order not found');
    if (order.status === 'CANCELLED') throw errors.conflict('A cancelled order cannot be dispatched');
    const ctx = await remainingForOrder(tx, order.id);
    if (!ctx) throw errors.validation('An issued invoice is required before a delivery note');

    const seen = new Set<string>();
    const stored: DeliveryNoteLine[] = [];
    for (const l of input.lines) {
      if (seen.has(l.sku)) throw errors.validation(`Line ${l.sku} appears twice`);
      seen.add(l.sku);
      const src = ctx.lines.find((x) => x.sku === l.sku);
      if (!src) throw errors.validation(`${l.sku} is not on the current invoice`);
      if (!Number.isInteger(l.qty) || l.qty < 1) throw errors.validation(`Quantity for ${l.sku} must be a whole number of at least 1`);
      if (l.qty > src.remainingQty) throw errors.validation(`Only ${src.remainingQty} unit(s) of ${l.sku} remain to dispatch`);
      stored.push({ sku: l.sku, title: src.title, qty: l.qty });
    }

    const created = await tx.deliveryNote.create({
      data: {
        deliveryNoteNumber: await nextDeliveryNoteNumber(tx),
        orderId: order.id,
        status: 'ISSUED',
        lines: stored as unknown as Prisma.InputJsonValue,
        recipient: (order.addressSnapshot ?? {}) as Prisma.InputJsonValue,
        courierName,
        note,
        issuedById: actor.id,
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'delivery_note.issued',
      entityType: 'delivery_note',
      entityId: created.id,
      after: { orderId: order.id, lines: stored.length, invoiceId: ctx.invoice.id },
    });
    return created;
  });
}

export async function cancelDeliveryNote(actor: CurrentUser, id: string, reason: string) {
  if (!actor.permissions.has(PERMISSIONS.DELIVERY_NOTE_MANAGE)) throw errors.forbidden();
  const why = reason.trim();
  if (why.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return db.$transaction(async (tx) => {
    const dn = await tx.deliveryNote.findUnique({ where: { id } });
    if (!dn) throw errors.notFound('Delivery note not found');
    if (dn.status !== 'ISSUED') throw errors.conflict('Only an issued delivery note can be cancelled');
    // Lock the order so cancellation and a new issue cannot interleave on the same remaining quantity.
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${dn.orderId}::uuid FOR UPDATE`;
    const updated = await tx.deliveryNote.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: why } });
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.cancelled', entityType: 'delivery_note', entityId: id, after: { status: 'CANCELLED' }, reason: why });
    return updated;
  });
}

/** Counts one printed copy and audits it. Prices never appear on this document. */
export async function recordDeliveryNotePrint(actor: CurrentUser, id: string): Promise<number> {
  if (!actor.permissions.has(PERMISSIONS.DELIVERY_NOTE_VIEW)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const dn = await tx.deliveryNote.findUnique({ where: { id }, select: { id: true } });
    if (!dn) throw errors.notFound('Delivery note not found');
    const row = await tx.deliveryNote.update({ where: { id }, data: { printCount: { increment: 1 } }, select: { printCount: true } });
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.print', entityType: 'delivery_note', entityId: id, after: { printCount: row.printCount } });
    return row.printCount;
  });
}

export async function listDeliveryNotes(input: { q: string; status: '' | 'ISSUED' | 'CANCELLED'; page: number; pageSize: number }) {
  const where: Prisma.DeliveryNoteWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { OR: [{ deliveryNoteNumber: { contains: input.q, mode: 'insensitive' } }, { order: { orderNumber: { contains: input.q, mode: 'insensitive' } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.deliveryNote.findMany({
      where,
      orderBy: { issuedAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { order: { select: { orderNumber: true } } },
    }),
    db.deliveryNote.count({ where }),
  ]);
  return {
    total,
    items: rows.map((d) => ({
      id: d.id,
      deliveryNoteNumber: d.deliveryNoteNumber,
      status: d.status,
      orderNumber: d.order.orderNumber,
      lineCount: parseDeliveryLines(d.lines).length,
      courierName: d.courierName,
      issuedAt: d.issuedAt,
    })),
  };
}

export async function getDeliveryNote(id: string) {
  const d = await db.deliveryNote.findUnique({ where: { id }, include: { order: { select: { id: true, orderNumber: true } } } });
  if (!d) throw errors.notFound('Delivery note not found');
  return {
    id: d.id,
    deliveryNoteNumber: d.deliveryNoteNumber,
    status: d.status,
    lines: parseDeliveryLines(d.lines),
    recipient: d.recipient,
    courierName: d.courierName,
    note: d.note,
    printCount: d.printCount,
    issuedAt: d.issuedAt,
    cancelledAt: d.cancelledAt,
    cancelReason: d.cancelReason,
    order: { id: d.order.id, orderNumber: d.order.orderNumber },
  };
}
