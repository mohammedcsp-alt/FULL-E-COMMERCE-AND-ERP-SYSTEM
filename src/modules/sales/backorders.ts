import 'server-only';
import type { BackorderStatus, Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { getNumberSetting } from '@/lib/settings';
import { addHours } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { notify } from '@/modules/notifications/notify';
import {
  availableOf,
  consumeForHandover,
  LIVE_RESERVATION_STATUSES,
  lockBalances,
  syncAlerts,
} from '@/modules/inventory/inventory';

/**
 * Backorders (V3.4, SAL-12, D-SAL-03).
 *
 * A backorder records the part of an order line that the order does not hold in stock. It is created only for a
 * positive shortfall (line qty minus live reservations and units already consumed for that order and SKU).
 *
 * Quantities (DB CHECK: allocated + fulfilled + cancelled <= requested):
 *   outstanding = requested − allocated − fulfilled − cancelled   (not yet covered by stock)
 *   allocated   = units held through an inventory reservation for the order, waiting to be fulfilled
 *   fulfilled   = units that left the warehouse for this line (physical stock consumed via consumeForHandover)
 *   cancelled   = units the business or customer gave up
 *
 * Stock rules: units are allocated only from `available` (physicalOnHand − reservedQty) under the inventory balance row
 * lock, so physical and reserved never go negative and reservations never exceed availability.
 *
 * Lock order (to avoid deadlocks): inventory balance rows first, then the backorder row, then the order row when it is
 * needed. Every mutation follows this order.
 */

export const OPEN_FOR_ALLOCATION: BackorderStatus[] = ['OPEN', 'PARTIALLY_ALLOCATED'];
export const ACTIVE_BACKORDER_STATUSES: BackorderStatus[] = ['OPEN', 'PARTIALLY_ALLOCATED', 'ALLOCATED'];
export const BACKORDER_STATUSES = ['OPEN', 'PARTIALLY_ALLOCATED', 'ALLOCATED', 'FULFILLED', 'CANCELLED'] as const;

type Quantities = { qtyRequested: number; qtyAllocated: number; qtyFulfilled: number; qtyCancelled: number };

export function outstandingOf(b: Quantities): number {
  return b.qtyRequested - b.qtyAllocated - b.qtyFulfilled - b.qtyCancelled;
}

/** Status is derived from quantities after every allocation or fulfilment. Cancellation sets CANCELLED explicitly. */
export function statusFor(b: Quantities): BackorderStatus {
  if (b.qtyFulfilled + b.qtyCancelled >= b.qtyRequested) return b.qtyFulfilled > 0 ? 'FULFILLED' : 'CANCELLED';
  if (b.qtyAllocated + b.qtyFulfilled + b.qtyCancelled >= b.qtyRequested) return 'ALLOCATED';
  if (b.qtyAllocated + b.qtyFulfilled + b.qtyCancelled > 0) return 'PARTIALLY_ALLOCATED';
  return 'OPEN';
}

function requireManage(actor: CurrentUser): void {
  if (!actor.permissions.has(PERMISSIONS.BACKORDER_MANAGE)) throw errors.forbidden();
}

function reasonOf(raw: string): string {
  const reason = raw.trim();
  if (reason.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return reason.slice(0, 500);
}

function checkVersion(current: number, expected: number | undefined | null): void {
  if (expected !== undefined && expected !== null && expected !== current) {
    throw errors.conflict('This backorder changed since you loaded it. Reload and try again.', { currentVersion: current });
  }
}

async function nextBackorderNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('backorder_seq') AS n`;
  return `BO-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

/** Locks one backorder row inside the caller's transaction and returns its current state. */
async function lockBackorderRow(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "backorders" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const bo = await tx.backorder.findUnique({ where: { id } });
  if (!bo) throw errors.notFound('Backorder not found');
  return bo;
}

/** Locks the SKU balance first, then the backorder row (the global lock order), then checks the expected version. */
async function lockBackorder(tx: Tx, id: string, expectedVersion?: number | null) {
  const pre = await tx.backorder.findUnique({ where: { id }, select: { skuId: true } });
  if (!pre) throw errors.notFound('Backorder not found');
  await lockBalances(tx, [pre.skuId]);
  const bo = await lockBackorderRow(tx, id);
  checkVersion(bo.version, expectedVersion);
  return bo;
}

/**
 * Releases `qty` units held by an order for one SKU, from its live reservations (newest first). Mirrors the split logic
 * of consumeForHandover: partial rows are shrunk and the released part is recorded as its own RELEASED row.
 * The caller must already hold the balance row lock.
 */
async function releaseUnits(tx: Tx, input: { orderId: string; skuId: string; qty: number; actorId: string | null; reason: string }) {
  if (input.qty <= 0) return;
  const live = await tx.inventoryReservation.findMany({
    where: { orderId: input.orderId, skuId: input.skuId, status: { in: LIVE_RESERVATION_STATUSES } },
    orderBy: { createdAt: 'desc' },
  });
  const liveTotal = live.reduce((n, r) => n + r.qty, 0);
  if (liveTotal < input.qty) throw errors.conflict('Reservation records are out of step with the backorder allocation');
  const balances = await lockBalances(tx, [input.skuId]);
  const b = balances.get(input.skuId)!;
  let remaining = input.qty;
  for (const r of live) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, r.qty);
    if (take === r.qty) {
      const flipped = await tx.inventoryReservation.updateMany({
        where: { id: r.id, status: { in: LIVE_RESERVATION_STATUSES } },
        data: { status: 'RELEASED', releasedAt: new Date(), reviewReason: input.reason, reviewedById: input.actorId },
      });
      if (flipped.count !== 1) throw errors.conflict('A reservation changed concurrently. Try again.');
    } else {
      await tx.inventoryReservation.update({ where: { id: r.id }, data: { qty: r.qty - take } });
      await tx.inventoryReservation.create({
        data: {
          orderId: r.orderId,
          skuId: r.skuId,
          qty: take,
          status: 'RELEASED',
          expiresAt: r.expiresAt,
          releasedAt: new Date(),
          reviewReason: input.reason,
          reviewedById: input.actorId,
        },
      });
    }
    remaining -= take;
  }
  await tx.inventoryBalance.update({
    where: { skuId: input.skuId },
    data: { reservedQty: { decrement: input.qty }, version: { increment: 1 } },
  });
  await tx.inventoryMovement.create({
    data: {
      skuId: input.skuId,
      qtyDelta: 0,
      balanceAfter: b.physicalOnHand,
      movementType: 'RESERVATION_RELEASE',
      sourceRef: input.orderId,
      actorId: input.actorId,
      note: `backorder release −${input.qty}: ${input.reason}`,
    },
  });
  await syncAlerts(tx, [input.skuId]);
}

/**
 * Allocates available stock to open backorders for one SKU, in priority order (priority desc, then oldest first).
 * Runs inside the caller's transaction. Assumes nothing about the caller's locks: it takes the balance lock itself.
 * Returns the number of units allocated by this call.
 */
async function allocateInTx(tx: Tx, actorId: string | null, skuId: string): Promise<number> {
  const balances = await lockBalances(tx, [skuId]);
  const b = balances.get(skuId);
  if (!b) return 0;
  let available = availableOf(b.physicalOnHand, b.reservedQty);
  if (available <= 0) return 0;

  const candidates = await tx.backorder.findMany({
    where: { skuId, status: { in: OPEN_FOR_ALLOCATION } },
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    select: { id: true },
  });
  const hours = await getNumberSetting(tx, 'reservation.hours', 24);
  const expiresAt = addHours(new Date(), Math.min(168, Math.max(1, hours)));

  let total = 0;
  for (const c of candidates) {
    if (available <= 0) break;
    const bo = await lockBackorderRow(tx, c.id); // re-read under lock: the status may have changed since the query
    if (!OPEN_FOR_ALLOCATION.includes(bo.status)) continue;
    const take = Math.min(available, outstandingOf(bo));
    if (take <= 0) continue;

    const order = await tx.order.findUniqueOrThrow({ where: { id: bo.orderId }, select: { customerId: true, orderNumber: true } });
    await topUpReservation(tx, { orderId: bo.orderId, skuId, qty: take, expiresAt, actorId });

    const nextQty = { qtyRequested: bo.qtyRequested, qtyAllocated: bo.qtyAllocated + take, qtyFulfilled: bo.qtyFulfilled, qtyCancelled: bo.qtyCancelled };
    const status = statusFor(nextQty);
    await tx.backorder.update({
      where: { id: bo.id },
      data: { qtyAllocated: nextQty.qtyAllocated, status, version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actorId,
      action: 'backorder.allocated',
      entityType: 'backorder',
      entityId: bo.id,
      before: { qtyAllocated: bo.qtyAllocated, status: bo.status },
      after: { qtyAllocated: nextQty.qtyAllocated, status, allocatedNow: take },
      reason: 'stock allocated to backorder',
    });
    await notify(tx, order.customerId, 'backorder.allocated', {
      backorderId: bo.id,
      backorderNumber: bo.backorderNumber,
      orderNumber: order.orderNumber,
      qtyAllocated: take,
      status,
    });
    available -= take;
    total += take;
  }
  return total;
}

/**
 * Records the shortfall of one order line. The shortfall is the line quantity minus the units the order already holds
 * (live reservations) or has consumed for that SKU. Nothing is invented: a line with no shortfall is refused.
 * Any stock that is free right now is allocated to the new backorder (and to older ones first, by priority).
 */
export async function recordBackorder(actor: CurrentUser, input: { orderItemId: string; reason: string }) {
  requireManage(actor);
  const reason = reasonOf(input.reason);
  return db.$transaction(async (tx) => {
    const item = await tx.orderItem.findUnique({ where: { id: input.orderItemId }, select: { id: true, orderId: true, skuId: true, qty: true } });
    if (!item) throw errors.notFound('Order line not found');
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${item.orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUniqueOrThrow({ where: { id: item.orderId }, select: { id: true, status: true, customerId: true } });
    if (order.status === 'CANCELLED') throw errors.conflict('A cancelled order has no backorders');

    const existing = await tx.backorder.findUnique({ where: { orderItemId: item.id }, select: { id: true } });
    if (existing) throw errors.conflict('This order line already has a backorder');
    const sameSku = await tx.orderItem.count({ where: { orderId: item.orderId, skuId: item.skuId } });
    if (sameSku > 1) throw errors.validation('This SKU appears on more than one line of the order; adjust the order first');

    const covered = await tx.inventoryReservation.aggregate({
      where: { orderId: item.orderId, skuId: item.skuId, status: { in: [...LIVE_RESERVATION_STATUSES, 'CONSUMED'] } },
      _sum: { qty: true },
    });
    const shortfall = item.qty - (covered._sum.qty ?? 0);
    if (shortfall <= 0) throw errors.validation('Nothing is short on this order line; the order already holds its full quantity');

    const bo = await tx.backorder.create({
      data: {
        backorderNumber: await nextBackorderNumber(tx),
        orderItemId: item.id,
        orderId: item.orderId,
        skuId: item.skuId,
        customerId: order.customerId,
        status: 'OPEN',
        qtyRequested: shortfall,
        reason,
        createdById: actor.id,
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'backorder.recorded',
      entityType: 'backorder',
      entityId: bo.id,
      after: { orderId: item.orderId, orderItemId: item.id, skuId: item.skuId, qtyRequested: shortfall },
      reason,
    });
    await allocateInTx(tx, actor.id, item.skuId);
    return tx.backorder.findUniqueOrThrow({ where: { id: bo.id } });
  });
}

/**
 * Allocation hook. Call it after any stock increase for the SKU: physical adjustment (adjustPhysical), import, or
 * restock of a GOOD return. Pass the caller's transaction as `client` to make the allocation part of that change;
 * without it the function runs its own transaction. Idempotent: with no new stock it allocates nothing.
 *
 * `actor` is null for system calls (no permission check); a user actor needs BACKORDER_MANAGE.
 */
/**
 * Adds `qty` units to the order's single LIVE reservation for this SKU, or creates it. The database enforces at most one
 * live reservation per (order, SKU) (partial unique index), so a second row is never inserted. Balance and movement
 * are written exactly as reserveLines does. Callers must already have checked availability under the balance lock.
 */
async function topUpReservation(
  tx: Tx,
  input: { orderId: string; skuId: string; qty: number; expiresAt: Date; actorId: string | null },
): Promise<void> {
  if (input.qty <= 0) return;
  const live = await tx.inventoryReservation.findFirst({
    where: { orderId: input.orderId, skuId: input.skuId, status: { in: LIVE_RESERVATION_STATUSES } },
    orderBy: { createdAt: 'desc' },
  });
  const balances = await lockBalances(tx, [input.skuId]);
  const b = balances.get(input.skuId)!;
  if (live) {
    await tx.inventoryReservation.update({ where: { id: live.id }, data: { qty: { increment: input.qty } } });
  } else {
    await tx.inventoryReservation.create({
      data: { orderId: input.orderId, skuId: input.skuId, qty: input.qty, status: 'ACTIVE', expiresAt: input.expiresAt },
    });
  }
  await tx.inventoryBalance.update({
    where: { skuId: input.skuId },
    data: { reservedQty: { increment: input.qty }, version: { increment: 1 } },
  });
  await tx.inventoryMovement.create({
    data: {
      skuId: input.skuId,
      qtyDelta: 0,
      balanceAfter: b.physicalOnHand,
      movementType: 'RESERVATION_HOLD',
      sourceRef: input.orderId,
      actorId: input.actorId,
      note: `backorder allocation reserved +${input.qty}`,
    },
  });
}

export async function allocateBackorders(actor: CurrentUser | null, skuId: string, client?: Tx): Promise<{ allocated: number }> {
  if (actor && !actor.permissions.has(PERMISSIONS.BACKORDER_MANAGE)) throw errors.forbidden();
  const actorId = actor?.id ?? null;
  const allocated = client ? await allocateInTx(client, actorId, skuId) : await db.$transaction((tx) => allocateInTx(tx, actorId, skuId));
  return { allocated };
}

/** Customer consent for partial fulfilment of this backorder (set once, audited). */
export async function recordConsent(actor: CurrentUser, id: string, input: { reason: string; expectedVersion?: number }) {
  requireManage(actor);
  const reason = reasonOf(input.reason);
  return db.$transaction(async (tx) => {
    const bo = await lockBackorder(tx, id, input.expectedVersion);
    if (!ACTIVE_BACKORDER_STATUSES.includes(bo.status)) throw errors.conflict(`A ${bo.status.toLowerCase()} backorder cannot take consent`);
    if (bo.partialConsent) throw errors.conflict('Consent is already recorded for this backorder');
    const updated = await tx.backorder.update({
      where: { id },
      data: { partialConsent: true, consentedAt: new Date(), version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'backorder.consent_recorded',
      entityType: 'backorder',
      entityId: id,
      before: { partialConsent: false },
      after: { partialConsent: true },
      reason,
    });
    return updated;
  });
}

/**
 * Fulfils `qty` allocated units. Units move from allocated to fulfilled and leave the warehouse (physical and reserved
 * both decrease through consumeForHandover). If the line would still be short of its full (non-cancelled) quantity,
 * the customer's recorded consent is required.
 */
export async function partialFulfil(actor: CurrentUser, id: string, input: { qty: number; expectedVersion?: number }) {
  requireManage(actor);
  if (!Number.isInteger(input.qty) || input.qty < 1) throw errors.validation('Fulfilled quantity must be a whole number of at least 1');
  return db.$transaction(async (tx) => {
    const bo = await lockBackorder(tx, id, input.expectedVersion);
    if (bo.status !== 'PARTIALLY_ALLOCATED' && bo.status !== 'ALLOCATED') throw errors.conflict(`A ${bo.status.toLowerCase()} backorder cannot be fulfilled`);
    if (input.qty > bo.qtyAllocated) throw errors.validation(`Only ${bo.qtyAllocated} allocated unit(s) can be fulfilled`);
    const newFulfilled = bo.qtyFulfilled + input.qty;
    const fullLine = bo.qtyRequested - bo.qtyCancelled;
    if (newFulfilled < fullLine && !bo.partialConsent) {
      throw errors.validation('Partial fulfilment needs the customer’s consent to be recorded first');
    }
    await consumeForHandover(tx, { orderId: bo.orderId, skuId: bo.skuId, qty: input.qty, actorId: actor.id });
    const nextQty = { qtyRequested: bo.qtyRequested, qtyAllocated: bo.qtyAllocated - input.qty, qtyFulfilled: newFulfilled, qtyCancelled: bo.qtyCancelled };
    const status = statusFor(nextQty);
    const updated = await tx.backorder.update({
      where: { id },
      data: { qtyAllocated: nextQty.qtyAllocated, qtyFulfilled: newFulfilled, status, version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'backorder.fulfilled',
      entityType: 'backorder',
      entityId: id,
      before: { qtyAllocated: bo.qtyAllocated, qtyFulfilled: bo.qtyFulfilled, status: bo.status },
      after: { qtyAllocated: nextQty.qtyAllocated, qtyFulfilled: newFulfilled, status },
      reason: `fulfilled ${input.qty}`,
    });
    return updated;
  });
}

/**
 * Cancels the backorder. Everything not yet fulfilled moves to qtyCancelled (allocated units included), and the
 * allocated units are released from the order's reservations back to available stock.
 */
export async function cancelBackorder(actor: CurrentUser, id: string, input: { reason: string; expectedVersion?: number }) {
  requireManage(actor);
  const reason = reasonOf(input.reason);
  return db.$transaction(async (tx) => {
    const bo = await lockBackorder(tx, id, input.expectedVersion);
    if (!ACTIVE_BACKORDER_STATUSES.includes(bo.status)) throw errors.conflict(`A ${bo.status.toLowerCase()} backorder cannot be cancelled`);
    const remaining = bo.qtyRequested - bo.qtyFulfilled - bo.qtyCancelled;
    await releaseUnits(tx, { orderId: bo.orderId, skuId: bo.skuId, qty: bo.qtyAllocated, actorId: actor.id, reason });
    const updated = await tx.backorder.update({
      where: { id },
      data: { qtyAllocated: 0, qtyCancelled: bo.qtyCancelled + remaining, status: 'CANCELLED', cancelReason: reason, version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'backorder.cancelled',
      entityType: 'backorder',
      entityId: id,
      before: { status: bo.status, qtyAllocated: bo.qtyAllocated, qtyCancelled: bo.qtyCancelled },
      after: { status: 'CANCELLED', qtyAllocated: 0, qtyCancelled: bo.qtyCancelled + remaining, releasedUnits: bo.qtyAllocated },
      reason,
    });
    return updated;
  });
}

/** Changes the allocation priority (higher is served first). Only BACKORDER_PRIORITIZE holders may do this. */
export async function setPriority(actor: CurrentUser, id: string, input: { priority: number; reason: string; expectedVersion?: number }) {
  if (!actor.permissions.has(PERMISSIONS.BACKORDER_PRIORITIZE)) throw errors.forbidden();
  const reason = reasonOf(input.reason);
  if (!Number.isInteger(input.priority) || input.priority < -100 || input.priority > 100) throw errors.validation('Priority must be a whole number from -100 to 100');
  return db.$transaction(async (tx) => {
    const bo = await lockBackorder(tx, id, input.expectedVersion);
    if (!ACTIVE_BACKORDER_STATUSES.includes(bo.status)) throw errors.conflict(`A ${bo.status.toLowerCase()} backorder cannot be re-prioritised`);
    const updated = await tx.backorder.update({ where: { id }, data: { priority: input.priority, version: { increment: 1 } } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'backorder.priority_changed',
      entityType: 'backorder',
      entityId: id,
      before: { priority: bo.priority },
      after: { priority: input.priority },
      reason,
    });
    return updated;
  });
}

/**
 * Quantity of this order line that has been fulfilled from backorder. Future invoicing must use this (or the line qty
 * held and handed over), never the unfulfilled quantity. This module does not change any invoice.
 */
export async function fulfilledQuantityFor(orderItemId: string, client: Pick<typeof db, 'backorder'> = db): Promise<number> {
  const bo = await client.backorder.findUnique({ where: { orderItemId }, select: { qtyFulfilled: true } });
  return bo?.qtyFulfilled ?? 0;
}

export type BackorderFilter = { q: string; status: '' | BackorderStatus; page: number; pageSize: number };

export async function listBackorders(input: BackorderFilter) {
  const where: Prisma.BackorderWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q
      ? {
          OR: [
            { backorderNumber: { contains: input.q, mode: 'insensitive' } },
            { order: { orderNumber: { contains: input.q, mode: 'insensitive' } } },
            { sku: { sku: { contains: input.q, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    db.backorder.findMany({
      where,
      orderBy: [{ status: 'asc' }, { priority: 'desc' }, { createdAt: 'asc' }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { order: { select: { orderNumber: true } }, sku: { select: { sku: true, nameEn: true } } },
    }),
    db.backorder.count({ where }),
  ]);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      backorderNumber: r.backorderNumber,
      status: r.status,
      orderNumber: r.order.orderNumber,
      sku: r.sku.sku,
      skuName: r.sku.nameEn,
      qtyRequested: r.qtyRequested,
      qtyAllocated: r.qtyAllocated,
      qtyFulfilled: r.qtyFulfilled,
      qtyCancelled: r.qtyCancelled,
      outstanding: outstandingOf(r),
      priority: r.priority,
      partialConsent: r.partialConsent,
      createdAt: r.createdAt,
    })),
  };
}

export async function getBackorder(id: string) {
  const r = await db.backorder.findUnique({
    where: { id },
    include: { order: { select: { id: true, orderNumber: true } }, sku: { select: { sku: true, nameEn: true } } },
  });
  if (!r) throw errors.notFound('Backorder not found');
  return {
    id: r.id,
    backorderNumber: r.backorderNumber,
    status: r.status,
    orderId: r.order.id,
    orderNumber: r.order.orderNumber,
    orderItemId: r.orderItemId,
    customerId: r.customerId,
    sku: r.sku.sku,
    skuName: r.sku.nameEn,
    qtyRequested: r.qtyRequested,
    qtyAllocated: r.qtyAllocated,
    qtyFulfilled: r.qtyFulfilled,
    qtyCancelled: r.qtyCancelled,
    outstanding: outstandingOf(r),
    priority: r.priority,
    partialConsent: r.partialConsent,
    consentedAt: r.consentedAt,
    reason: r.reason,
    cancelReason: r.cancelReason,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Audit trail for one backorder, oldest first. */
export async function backorderHistory(id: string) {
  return db.auditLog.findMany({
    where: { entityType: 'backorder', entityId: id },
    orderBy: { occurredAt: 'asc' },
    select: { id: true, action: true, before: true, after: true, reason: true, occurredAt: true, actorId: true },
  });
}

/** Navigation counter: open backorders waiting for stock. Zero when the viewer cannot see backorders. */
export async function backorderCounters(permissions: ReadonlySet<string>): Promise<{ openCount: number }> {
  if (!permissions.has(PERMISSIONS.BACKORDER_VIEW)) return { openCount: 0 };
  const openCount = await db.backorder.count({ where: { status: { in: OPEN_FOR_ALLOCATION } } });
  return { openCount };
}
