import 'server-only';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { lockBalances, syncAlerts } from '@/modules/inventory/inventory';
import { createCreditNoteDraftInTx } from './credit-notes';
import { allocateBackorders } from './backorders';

/**
 * Sales Returns (V3.4, SAL-07, D-SAL-06).
 *
 * Lifecycle: REQUESTED → APPROVED (or REJECTED / CANCELLED) → RECEIVED (physical receipt, quantities) → CLOSED (every
 * received line inspected). Stock returns to the balance only at inspection, once per line, and only for GOOD goods.
 * DAMAGED goods are recorded as SCRAPPED and never restocked. Approval is by a second person (maker–checker).
 * A credit note is drafted from received quantities; it still needs its own approval before posting.
 */

export type ReturnLineInput = { sku: string; qty: number };
export type ReceiptInput = { sku: string; receivedQty: number };
export type InspectionInput = { sku: string; condition: 'GOOD' | 'DAMAGED' };

const ACTIVE_STATUSES = ['REQUESTED', 'APPROVED', 'RECEIVED', 'CLOSED'] as const;

async function nextReturnNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('sales_return_seq') AS n`;
  return `RT-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

async function lockReturn(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "sales_returns" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const r = await tx.salesReturn.findUnique({ where: { id }, include: { lines: true } });
  if (!r) throw errors.notFound('Return not found');
  return r;
}

export async function createReturnRequest(actor: CurrentUser, input: { orderId: string; reason: string; lines: ReturnLineInput[] }) {
  if (!actor.permissions.has(PERMISSIONS.RETURN_MANAGE)) throw errors.forbidden();
  const reason = input.reason.trim();
  if (reason.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  if (input.lines.length === 0) throw errors.validation('Add at least one line');

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${input.orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, status: true } });
    if (!order) throw errors.notFound('Order not found');
    if (order.status === 'CANCELLED') throw errors.conflict('A cancelled order has no returns');
    const shipment = await tx.courierShipment.findUnique({ where: { orderId: order.id }, select: { id: true } });
    if (!shipment) throw errors.validation('Goods must be handed over before a return can be requested');
    const invoice = await tx.salesInvoice.findFirst({ where: { orderId: order.id, status: 'ISSUED' }, orderBy: { revision: 'desc' } });
    if (!invoice) throw errors.validation('An issued invoice is required before a return');

    const invoiceLines = (invoice.lines as unknown as Array<{ sku: string; title: string; qty: number }>) ?? [];
    const items = await tx.orderItem.findMany({ where: { orderId: order.id }, select: { skuId: true, skuSnapshot: true } });
    const priorReturns = await tx.salesReturnLine.findMany({
      where: { salesReturn: { orderId: order.id, status: { in: [...ACTIVE_STATUSES] } } },
      select: { sku: true, requestedQty: true },
    });
    const returnedSoFar = new Map<string, number>();
    for (const l of priorReturns) returnedSoFar.set(l.sku, (returnedSoFar.get(l.sku) ?? 0) + l.requestedQty);

    const seen = new Set<string>();
    const lines: Array<{ skuId: string; sku: string; title: string; requestedQty: number }> = [];
    for (const l of input.lines) {
      if (seen.has(l.sku)) throw errors.validation(`Line ${l.sku} appears twice`);
      seen.add(l.sku);
      const src = invoiceLines.find((x) => x.sku === l.sku);
      if (!src) throw errors.validation(`${l.sku} is not on the current invoice`);
      if (!Number.isInteger(l.qty) || l.qty < 1) throw errors.validation(`Quantity for ${l.sku} must be a whole number of at least 1`);
      const remaining = src.qty - (returnedSoFar.get(l.sku) ?? 0);
      if (l.qty > remaining) throw errors.validation(`Only ${remaining} unit(s) of ${l.sku} can still be returned`);
      const item = items.find((i) => i.skuSnapshot === l.sku);
      if (!item) throw errors.validation(`${l.sku} is not an item on this order`);
      lines.push({ skuId: item.skuId, sku: l.sku, title: src.title, requestedQty: l.qty });
    }

    const ret = await tx.salesReturn.create({
      data: {
        returnNumber: await nextReturnNumber(tx),
        orderId: order.id,
        invoiceId: invoice.id,
        reason,
        requestedById: actor.id,
        lines: { create: lines },
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_return.requested', entityType: 'sales_return', entityId: ret.id, after: { orderId: order.id, lines: lines.length }, reason });
    return ret;
  });
}

/** A second person decides. The requester can never approve their own return. */
export async function decideReturn(actor: CurrentUser, id: string, input: { approve: boolean; reason: string }) {
  if (!actor.permissions.has(PERMISSIONS.RETURN_APPROVE)) throw errors.forbidden();
  const reason = input.reason.trim();
  if (reason.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return db.$transaction(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== 'REQUESTED') throw errors.conflict('Only a requested return can be decided');
    if (r.requestedById === actor.id) throw errors.forbidden('You cannot approve your own return request');
    const status = input.approve ? 'APPROVED' : 'REJECTED';
    const updated = await tx.salesReturn.update({
      where: { id },
      data: { status, approvedById: actor.id, decisionReason: reason, decidedAt: new Date() },
    });
    await writeAudit(tx, { actorId: actor.id, action: input.approve ? 'sales_return.approved' : 'sales_return.rejected', entityType: 'sales_return', entityId: id, after: { status }, reason });
    return updated;
  });
}

export async function cancelReturn(actor: CurrentUser, id: string, reason: string) {
  if (!actor.permissions.has(PERMISSIONS.RETURN_MANAGE)) throw errors.forbidden();
  const why = reason.trim();
  if (why.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return db.$transaction(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== 'REQUESTED') throw errors.conflict('Only a requested return can be cancelled');
    if (r.requestedById !== actor.id) throw errors.forbidden('Only the requester can cancel this return');
    const updated = await tx.salesReturn.update({ where: { id }, data: { status: 'CANCELLED', decisionReason: why, decidedAt: new Date() } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_return.cancelled', entityType: 'sales_return', entityId: id, after: { status: 'CANCELLED' }, reason: why });
    return updated;
  });
}

/** Physical receipt. Every line must be stated; received quantity may be less than requested (shortfall is recorded). */
export async function receiveReturn(actor: CurrentUser, id: string, receipts: ReceiptInput[]) {
  if (!actor.permissions.has(PERMISSIONS.RETURN_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== 'APPROVED') throw errors.conflict('Only an approved return can be received');
    const bySku = new Map(receipts.map((x) => [x.sku, x.receivedQty]));
    for (const line of r.lines) {
      const q = bySku.get(line.sku);
      if (q === undefined) throw errors.validation(`Receipt for ${line.sku} is missing`);
      if (!Number.isInteger(q) || q < 0 || q > line.requestedQty) throw errors.validation(`Received quantity for ${line.sku} must be between 0 and ${line.requestedQty}`);
      await tx.salesReturnLine.update({ where: { id: line.id }, data: { receivedQty: q } });
    }
    const updated = await tx.salesReturn.update({ where: { id }, data: { status: 'RECEIVED', receivedAt: new Date() } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_return.received', entityType: 'sales_return', entityId: id, after: { receipts } });
    return updated;
  });
}

/**
 * Inspection. GOOD goods are restocked (balance +qty, RETURN_RESTOCK movement); DAMAGED goods are scrapped with no stock
 * change. Each line is decided once: a decided line is never restocked again. Closes the return when all lines are decided.
 */
export async function inspectReturn(actor: CurrentUser, id: string, decisions: InspectionInput[]) {
  if (!actor.permissions.has(PERMISSIONS.RETURN_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.status !== 'RECEIVED') throw errors.conflict('Only a received return can be inspected');
    const byLine = new Map(r.lines.map((l) => [l.sku, l]));
    const now = new Date();
    const skuIds: string[] = [];
    for (const d of decisions) {
      const line = byLine.get(d.sku);
      if (!line) throw errors.validation(`${d.sku} is not on this return`);
      if (line.disposition) throw errors.conflict(`${d.sku} was already inspected`);
      if ((line.receivedQty ?? 0) === 0) throw errors.validation(`Nothing was received for ${d.sku}`);
    }
    // every received, not-yet-inspected line must be decided in this request
    const pending = r.lines.filter((l) => !l.disposition && (l.receivedQty ?? 0) > 0);
    for (const l of pending) if (!decisions.some((d) => d.sku === l.sku)) throw errors.validation(`Inspection for ${l.sku} is missing`);

    for (const d of decisions) {
      const line = byLine.get(d.sku)!;
      const qty = line.receivedQty!;
      if (d.condition === 'GOOD') {
        const balances = await lockBalances(tx, [line.skuId]);
        const b = balances.get(line.skuId)!;
        const after = b.physicalOnHand + qty;
        await tx.inventoryBalance.update({ where: { skuId: line.skuId }, data: { physicalOnHand: after, version: { increment: 1 } } });
        await tx.inventoryMovement.create({
          data: { skuId: line.skuId, qtyDelta: qty, balanceAfter: after, movementType: 'RETURN_RESTOCK', sourceRef: r.returnNumber, actorId: actor.id, note: `Return ${r.returnNumber}` },
        });
        skuIds.push(line.skuId);
      }
      await tx.salesReturnLine.update({
        where: { id: line.id },
        data: { condition: d.condition, disposition: d.condition === 'GOOD' ? 'RESTOCKED' : 'SCRAPPED', inspectedAt: now, inspectedById: actor.id },
      });
    }
    if (skuIds.length) await syncAlerts(tx, skuIds);
    for (const skuId of skuIds) await allocateBackorders(null, skuId, tx);

    const after = await tx.salesReturnLine.findMany({ where: { returnId: id } });
    const allDone = after.every((l) => (l.receivedQty ?? 0) === 0 || l.disposition !== null);
    const updated = await tx.salesReturn.update({
      where: { id },
      data: allDone ? { status: 'CLOSED', closedAt: now } : {},
    });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_return.inspected', entityType: 'sales_return', entityId: id, after: { decisions, closed: allDone } });
    return updated;
  });
}

/**
 * Drafts a credit note for the received quantities at the invoiced unit price. Posting still needs a second approver.
 *
 * Duplicate-draft defect fix: the return row is locked and the draft is created with sourceKey `return:<id>` in the SAME
 * transaction that links it to the return. A concurrent or retried request either sees the existing link (and returns that
 * note) or waits on the lock; the unique index on credit_notes.sourceKey and the unique creditNoteId on sales_returns make a
 * second, orphaned draft impossible. Partial credits on the same invoice are unaffected (only the return source key is unique).
 */
export async function draftCreditNoteForReturn(actor: CurrentUser, id: string) {
  if (!actor.permissions.has(PERMISSIONS.CREDIT_NOTE_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const r = await lockReturn(tx, id);
    if (r.creditNoteId) {
      return tx.creditNote.findUniqueOrThrow({ where: { id: r.creditNoteId } });
    }
    if (r.status !== 'RECEIVED' && r.status !== 'CLOSED') throw errors.conflict('A credit note can be drafted only after receipt');
    const invoice = await tx.salesInvoice.findUniqueOrThrow({ where: { id: r.invoiceId } });
    const invLines = (invoice.lines as unknown as Array<{ sku: string; unitPrice: string; qty: number }>) ?? [];
    const lines = r.lines
      .filter((l) => (l.receivedQty ?? 0) > 0)
      .map((l) => {
        const src = invLines.find((x) => x.sku === l.sku)!;
        const qty = l.receivedQty!;
        return { sku: l.sku, qty, amount: new Prisma.Decimal(src.unitPrice).mul(qty).toFixed(0) };
      });
    if (lines.length === 0) throw errors.validation('Nothing was received, so there is nothing to credit');
    const note = await createCreditNoteDraftInTx(tx, actor, {
      invoiceId: r.invoiceId,
      reason: `Return ${r.returnNumber}: ${r.reason}`.slice(0, 500),
      lines,
      sourceKey: `return:${r.id}`,
    });
    await tx.salesReturn.update({ where: { id: r.id }, data: { creditNoteId: note.id } });
    await writeAudit(tx, { actorId: actor.id, action: 'sales_return.credit_note_drafted', entityType: 'sales_return', entityId: id, after: { creditNoteId: note.id } });
    return note;
  });
}

export async function listReturns(input: { q: string; status: '' | (typeof ACTIVE_STATUSES)[number] | 'REJECTED' | 'CANCELLED'; page: number; pageSize: number }) {
  const where: Prisma.SalesReturnWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { OR: [{ returnNumber: { contains: input.q, mode: 'insensitive' } }, { order: { orderNumber: { contains: input.q, mode: 'insensitive' } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.salesReturn.findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { order: { select: { orderNumber: true } }, lines: { select: { requestedQty: true } } },
    }),
    db.salesReturn.count({ where }),
  ]);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      returnNumber: r.returnNumber,
      status: r.status,
      orderNumber: r.order.orderNumber,
      units: r.lines.reduce((n, l) => n + l.requestedQty, 0),
      requestedAt: r.requestedAt,
    })),
  };
}

export async function getReturn(id: string) {
  const r = await db.salesReturn.findUnique({
    where: { id },
    include: {
      order: { select: { id: true, orderNumber: true } },
      requestedBy: { select: { id: true } },
      approvedBy: { select: { id: true } },
      creditNote: { select: { id: true, creditNoteNumber: true, status: true } },
      lines: { orderBy: { sku: 'asc' } },
    },
  });
  if (!r) throw errors.notFound('Return not found');
  return {
    id: r.id,
    returnNumber: r.returnNumber,
    status: r.status,
    reason: r.reason,
    decisionReason: r.decisionReason,
    requestedById: r.requestedBy.id,
    approvedById: r.approvedBy?.id ?? null,
    requestedAt: r.requestedAt,
    decidedAt: r.decidedAt,
    receivedAt: r.receivedAt,
    closedAt: r.closedAt,
    order: r.order,
    creditNote: r.creditNote,
    lines: r.lines.map((l) => ({ id: l.id, sku: l.sku, title: l.title, requestedQty: l.requestedQty, receivedQty: l.receivedQty, condition: l.condition, disposition: l.disposition })),
  };
}
