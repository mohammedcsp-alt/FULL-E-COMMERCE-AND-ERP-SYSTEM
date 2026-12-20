import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { adjustPhysical, releaseOrderReservations } from '@/modules/inventory/inventory';
import {
  allocateBackorders,
  cancelBackorder,
  fulfilledQuantityFor,
  partialFulfil,
  recordBackorder,
  recordConsent,
  setPriority,
} from '@/modules/sales/backorders';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const manager = () => actorFor(STAFF.manager);
const picker = () => actorFor(STAFF.picker); // fulfilment staff: no backorder permissions

async function balanceOf(skuId: string) {
  return db.inventoryBalance.findUniqueOrThrow({ where: { skuId } });
}

/** Units held by the order for this SKU through live reservations. */
async function heldBy(orderId: string, skuId: string) {
  const r = await db.inventoryReservation.aggregate({
    where: { orderId, skuId, status: { in: ['ACTIVE', 'REVIEW_REQUIRED', 'EXTENDED'] } },
    _sum: { qty: true },
  });
  return r._sum.qty ?? 0;
}

/** Physical never negative, reserved never negative or above physical, and reserved equals the live reservation rows. */
async function expectHealthy(skuId: string) {
  const b = await balanceOf(skuId);
  expect(b.physicalOnHand).toBeGreaterThanOrEqual(0);
  expect(b.reservedQty).toBeGreaterThanOrEqual(0);
  expect(b.reservedQty).toBeLessThanOrEqual(b.physicalOnHand);
  const live = await db.inventoryReservation.aggregate({
    where: { skuId, status: { in: ['ACTIVE', 'REVIEW_REQUIRED', 'EXTENDED'] } },
    _sum: { qty: true },
  });
  expect(b.reservedQty).toBe(live._sum.qty ?? 0);
  return b;
}

async function addStock(skuId: string, delta: number) {
  const m = await manager();
  await db.$transaction((tx) => adjustPhysical(tx, { skuId, mode: 'DELTA', value: delta, reason: 'test receipt', actorId: m.id }));
}

async function releaseHold(orderId: string) {
  const m = await manager();
  await db.$transaction((tx) => releaseOrderReservations(tx, { orderId, actorId: m.id, reason: 'test: hold released' }));
}

/**
 * Creates a shortfall on an existing SKU: an order takes `qty` units, its hold is released, and a competing order takes the
 * same free units. The order line then has no stock behind it, so recording a backorder is the only way to keep it.
 */
async function shortLine(sku: { skuId: string; sku: string }, qty: number) {
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: sku.sku, qty }]);
  const line = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id, skuId: sku.skuId } });
  await releaseHold(order.id);
  await placeTestOrder(await createActiveCustomer('LEVEL_A'), [{ sku: sku.sku, qty }]);
  return { orderId: order.id, orderItemId: line.id, customerId: customer.userId };
}

/** A single-line order whose shortfall is recorded while no stock is free. */
async function waitingBackorder(qty: number) {
  const item = await makeSku({ nameEn: uniq('BO WAIT '), physical: qty });
  const line = await shortLine(item, qty);
  const bo = await recordBackorder(await manager(), { orderItemId: line.orderItemId, reason: 'stock released on hold expiry' });
  return { ...item, ...line, backorderId: bo.id };
}

describe('V3.4 sales backorders (SAL-12, D-SAL-03)', () => {
  it('records only a positive shortfall and allocates it when stock is free', async () => {
    const item = await makeSku({ nameEn: uniq('BO SHORT '), physical: 10 });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 4 }]);
    const line = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    const m = await manager();

    // The order holds its full quantity: there is no shortfall to record.
    await expect(recordBackorder(m, { orderItemId: line.id, reason: 'no shortage here' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // The hold is released; the shortfall is now the full 4 units and stock is free, so 4 are allocated at once.
    await releaseHold(order.id);
    const bo = await recordBackorder(m, { orderItemId: line.id, reason: 'hold released by review' });
    expect(bo.qtyRequested).toBe(4);
    expect(bo.qtyAllocated).toBe(4);
    expect(bo.status).toBe('ALLOCATED');
    expect(await heldBy(order.id, item.skuId)).toBe(4);
    await expectHealthy(item.skuId);

    // One backorder per order line.
    await expect(recordBackorder(m, { orderItemId: line.id, reason: 'duplicate attempt' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('allocates partially as stock arrives, never beyond availability, and is idempotent', async () => {
    const f = await waitingBackorder(3);
    const bo0 = await db.backorder.findUniqueOrThrow({ where: { id: f.backorderId } });
    expect(bo0.status).toBe('OPEN');
    expect(bo0.qtyAllocated).toBe(0);

    await addStock(f.skuId, 2);
    expect((await allocateBackorders(null, f.skuId)).allocated).toBe(2);
    let bo = await db.backorder.findUniqueOrThrow({ where: { id: f.backorderId } });
    expect(bo.status).toBe('PARTIALLY_ALLOCATED');
    expect(bo.qtyAllocated).toBe(2);
    await expectHealthy(f.skuId);

    await addStock(f.skuId, 10);
    expect((await allocateBackorders(null, f.skuId)).allocated).toBe(1);
    bo = await db.backorder.findUniqueOrThrow({ where: { id: f.backorderId } });
    expect(bo.status).toBe('ALLOCATED');
    expect(bo.qtyAllocated).toBe(3);
    expect(await heldBy(f.orderId, f.skuId)).toBe(3);
    const b = await expectHealthy(f.skuId);
    expect(b.reservedQty).toBeLessThanOrEqual(b.physicalOnHand);

    // The customer is told when units are allocated.
    const notes = await db.notification.count({ where: { recipientId: f.customerId, type: 'backorder.allocated' } });
    expect(notes).toBeGreaterThanOrEqual(2);

    // Second run with no new stock allocates nothing.
    expect((await allocateBackorders(null, f.skuId)).allocated).toBe(0);
    bo = await db.backorder.findUniqueOrThrow({ where: { id: f.backorderId } });
    expect(bo.qtyAllocated).toBe(3);
    expect(bo.version).toBeGreaterThan(bo0.version);
  });

  it('allocates in priority order, then by age', async () => {
    const item = await makeSku({ nameEn: uniq('BO PRIO '), physical: 4 });
    const older = await shortLine(item, 2);
    const newer = await shortLine(item, 2);
    const m = await manager();
    const boOlder = await recordBackorder(m, { orderItemId: older.orderItemId, reason: 'older line short' });
    const boNewer = await recordBackorder(m, { orderItemId: newer.orderItemId, reason: 'newer line short' });
    expect(boOlder.status).toBe('OPEN');
    expect(boNewer.status).toBe('OPEN');

    await setPriority(m, boNewer.id, { priority: 10, reason: 'customer is a key account' });
    await addStock(item.skuId, 2);
    await allocateBackorders(null, item.skuId);

    const a = await db.backorder.findUniqueOrThrow({ where: { id: boNewer.id } });
    const b = await db.backorder.findUniqueOrThrow({ where: { id: boOlder.id } });
    expect(a.qtyAllocated).toBe(2);
    expect(b.qtyAllocated).toBe(0);
    await expectHealthy(item.skuId);
  });

  it('refuses partial fulfilment without consent; accepts it after consent and moves units to fulfilled', async () => {
    const item = await makeSku({ nameEn: uniq('BO PART '), physical: 4 });
    const line = await shortLine(item, 4);
    const m = await manager();
    const bo = await recordBackorder(m, { orderItemId: line.orderItemId, reason: 'partial stock on hand' });
    expect(bo.qtyRequested).toBe(4);
    expect(bo.qtyAllocated).toBe(0);

    // Two units arrive: partial allocation.
    await addStock(item.skuId, 2);
    await allocateBackorders(null, item.skuId);
    let cur = await db.backorder.findUniqueOrThrow({ where: { id: bo.id } });
    expect(cur.qtyAllocated).toBe(2);
    expect(cur.status).toBe('PARTIALLY_ALLOCATED');

    // Fulfilling 2 of a 4-unit line needs the customer's consent.
    await expect(partialFulfil(m, bo.id, { qty: 2 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    cur = await db.backorder.findUniqueOrThrow({ where: { id: bo.id } });
    expect(cur.qtyFulfilled).toBe(0);

    await recordConsent(m, bo.id, { reason: 'customer agreed by phone' });
    const before = await balanceOf(item.skuId);
    await partialFulfil(m, bo.id, { qty: 2 });
    cur = await db.backorder.findUniqueOrThrow({ where: { id: bo.id } });
    expect(cur.qtyFulfilled).toBe(2);
    expect(cur.qtyAllocated).toBe(0);
    expect(await fulfilledQuantityFor(line.orderItemId)).toBe(2);
    expect(await fulfilledQuantityFor('00000000-0000-4000-8000-0000000000ff')).toBe(0);

    // Units left the warehouse exactly once.
    const after = await expectHealthy(item.skuId);
    expect(before.physicalOnHand - after.physicalOnHand).toBe(2);
    expect(before.reservedQty - after.reservedQty).toBe(2);

    // Nothing is allocated any more, so another fulfilment is refused.
    await expect(partialFulfil(m, bo.id, { qty: 1 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('cancellation moves the outstanding quantity to cancelled and releases the allocation', async () => {
    const item = await makeSku({ nameEn: uniq('BO CANCEL '), physical: 4 });
    const line = await shortLine(item, 4);
    const m = await manager();
    const bo = await recordBackorder(m, { orderItemId: line.orderItemId, reason: 'stock short on hold release' });
    await addStock(item.skuId, 2);
    await allocateBackorders(null, item.skuId);
    const cur = await db.backorder.findUniqueOrThrow({ where: { id: bo.id } });
    expect(cur.qtyAllocated).toBe(2);

    const before = await balanceOf(item.skuId);
    const cancelled = await cancelBackorder(m, bo.id, { reason: 'customer withdrew the order' });
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.qtyAllocated).toBe(0);
    expect(cancelled.qtyCancelled).toBe(4);
    expect(await heldBy(line.orderId, item.skuId)).toBe(0);

    const after = await expectHealthy(item.skuId);
    expect(before.reservedQty - after.reservedQty).toBe(2);
    expect(after.reservedQty).toBeLessThanOrEqual(after.physicalOnHand);

    // Cancelled backorders receive no further allocation.
    await addStock(item.skuId, 5);
    expect((await allocateBackorders(null, item.skuId)).allocated).toBe(0);
    await expect(cancelBackorder(m, bo.id, { reason: 'cancel again' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('concurrent allocation attempts never over-allocate', async () => {
    const item = await makeSku({ nameEn: uniq('BO RACE '), physical: 6 });
    const lines = [await shortLine(item, 2), await shortLine(item, 2), await shortLine(item, 2)];
    const m = await manager();
    for (const l of lines) await recordBackorder(m, { orderItemId: l.orderItemId, reason: 'race fixture shortage' });
    await addStock(item.skuId, 3); // three free units for three backorders of 2

    const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => allocateBackorders(null, item.skuId)));
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);

    const rows = await db.backorder.findMany({ where: { skuId: item.skuId } });
    const allocated = rows.reduce((n, r) => n + r.qtyAllocated, 0);
    expect(allocated).toBe(3);
    for (const r of rows) expect(r.qtyAllocated).toBeLessThanOrEqual(r.qtyRequested);
    const b = await expectHealthy(item.skuId);
    expect(b.reservedQty).toBe(b.physicalOnHand);
  });

  it('an actor without backorder permissions is refused on every mutation', async () => {
    const f = await waitingBackorder(2);
    const p = await picker();
    await expect(recordBackorder(p, { orderItemId: f.orderItemId, reason: 'unauthorised attempt' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(allocateBackorders(p, f.skuId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(recordConsent(p, f.backorderId, { reason: 'unauthorised attempt' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(cancelBackorder(p, f.backorderId, { reason: 'unauthorised attempt' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(setPriority(p, f.backorderId, { priority: 5, reason: 'unauthorised attempt' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const bo = await db.backorder.findUniqueOrThrow({ where: { id: f.backorderId } });
    expect(bo.status).toBe('OPEN');
    expect(bo.partialConsent).toBe(false);
  });
});
