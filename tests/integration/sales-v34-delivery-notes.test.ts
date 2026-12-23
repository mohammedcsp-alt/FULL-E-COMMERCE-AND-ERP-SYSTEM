import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import {
  cancelDeliveryNote,
  createDeliveryNoteDraft,
  getDeliveryNote,
  getOrderRemaining,
  issueDeliveryNote,
  listDeliveryNotes,
  recordDeliveryNotePrint,
  setDeliveryNoteArchived,
  transitionDeliveryNote,
  updateDeliveryNoteQuantities,
  updateDeliveryNoteDraft,
} from '@/modules/sales/delivery-notes';
import { renderDeliveryNoteDocument } from '@/modules/sales/delivery-note-export';

/** Delivery notifications (04): references, remaining quantities, workflow, reservations, partial issue, cancel, trash, permissions. */

const LIST = { q: '', statuses: [], view: 'active' as const, channel: '', customerId: '', dateField: 'issue' as const, from: '', to: '', sort: 'deliveryNoteNumber' as const, dir: 'desc' as const, page: 1, pageSize: 100 };

async function stock(skuId: string) {
  return db.inventoryBalance.findUniqueOrThrow({ where: { skuId } });
}

async function orderWith(qty: number) {
  const item = await makeSku({ nameEn: uniq('DN '), physical: 50, prices: { LEVEL_A: 1000 } });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty }]);
  return { order, item, customer };
}

/** Walks a note to ISSUED, counting `counted` units of its single line. */
async function driveToIssued(m: Awaited<ReturnType<typeof actorFor>>, noteId: string, counted: number) {
  const d = await getDeliveryNote(m, noteId);
  const row = d.rows[0];
  await transitionDeliveryNote(m, noteId, 'PREPARATION');
  await updateDeliveryNoteQuantities(m, noteId, [{ id: row.id, preparedQty: counted }]);
  await transitionDeliveryNote(m, noteId, 'COUNTING_PENDING');
  await transitionDeliveryNote(m, noteId, 'COUNTING');
  await updateDeliveryNoteQuantities(m, noteId, [{ id: row.id, countedQty: counted }]);
  await transitionDeliveryNote(m, noteId, 'ISSUED');
}

describe('Delivery notifications (04-Delivery-Notifications)', () => {
  it('a draft pre-fills the remaining order quantity, references the order, and moves no stock', async () => {
    const { order, item } = await orderWith(3);
    const m = await actorFor(STAFF.manager);
    const before = await stock(item.skuId);
    const created = await createDeliveryNoteDraft(m, { orderId: order.id });
    expect(created.deliveryNoteNumber).toMatch(/^DN-\d{4}-\d{6}$/);
    const d = await getDeliveryNote(m, created.id);
    expect(d).toMatchObject({ status: 'DRAFT', invoice: null, order: { id: order.id } });
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0]).toMatchObject({ requestedQty: 3, preparedQty: null, reservedQty: 3 });
    const after = await stock(item.skuId);
    expect(after.physicalOnHand).toBe(before.physicalOnHand);
    expect(after.reservedQty).toBe(before.reservedQty);
    const remaining = await getOrderRemaining(m, order.id);
    expect(remaining.lines[0].remainingQty).toBe(0);
  });

  it('refuses a quantity above what remains, and a second draft for the same quantity', async () => {
    const { order } = await orderWith(2);
    const m = await actorFor(STAFF.manager);
    const rem = await getOrderRemaining(m, order.id);
    const line = rem.lines[0];
    await expect(createDeliveryNoteDraft(m, { orderId: order.id, lines: [{ orderItemId: line.orderItemId, requestedQty: 3 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await createDeliveryNoteDraft(m, { orderId: order.id, lines: [{ orderItemId: line.orderItemId, requestedQty: 2 }] });
    await expect(createDeliveryNoteDraft(m, { orderId: order.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('follows the workflow in order; repeating the current target is idempotent; backward or skipped moves are refused', async () => {
    const { order } = await orderWith(2);
    const m = await actorFor(STAFF.manager);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id });
    await expect(transitionDeliveryNote(m, id, 'ISSUED')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(transitionDeliveryNote(m, id, 'COUNTING_PENDING')).rejects.toMatchObject({ code: 'CONFLICT' });
    await driveToIssued(m, id, 2);
    const again = await transitionDeliveryNote(m, id, 'ISSUED');
    expect(again.replayed).toBe(true);
    await expect(transitionDeliveryNote(m, id, 'PREPARATION')).rejects.toMatchObject({ code: 'CONFLICT' });
    const d = await getDeliveryNote(m, id);
    expect(d.status).toBe('ISSUED');
    expect(d.events.map((e) => e.toStatus)).toEqual(['ISSUED', 'COUNTING', 'COUNTING_PENDING', 'PREPARATION', 'DRAFT']);
    expect(d.lines).toEqual([{ sku: expect.any(String), title: expect.any(String), qty: 2 }]);
  });

  it('prepared quantity may not exceed the reserved stock for the order', async () => {
    const { order } = await orderWith(2);
    const m = await actorFor(STAFF.manager);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id });
    await transitionDeliveryNote(m, id, 'PREPARATION');
    const row = (await getDeliveryNote(m, id)).rows[0];
    await expect(updateDeliveryNoteQuantities(m, id, [{ id: row.id, preparedQty: 3 }])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    // Reservation released after the draft was made: preparation may not promise stock that is no longer reserved.
    await db.inventoryReservation.updateMany({ where: { orderId: order.id }, data: { status: 'RELEASED' } });
    await expect(updateDeliveryNoteQuantities(m, id, [{ id: row.id, preparedQty: 2 }])).rejects.toMatchObject({ code: 'STOCK_CHANGED' });
    expect((await getDeliveryNote(m, id)).rows[0].preparedQty).toBeNull();
  });

  it('a partial issue needs a reason; the rest stays available on a second note; over-issue is refused', async () => {
    const { order } = await orderWith(5);
    const m = await actorFor(STAFF.manager);
    const first = await createDeliveryNoteDraft(m, { orderId: order.id, lines: [{ orderItemId: (await getOrderRemaining(m, order.id)).lines[0].orderItemId, requestedQty: 5 }] });
    const row = (await getDeliveryNote(m, first.id)).rows[0];
    await transitionDeliveryNote(m, first.id, 'PREPARATION');
    await updateDeliveryNoteQuantities(m, first.id, [{ id: row.id, preparedQty: 3 }]);
    await transitionDeliveryNote(m, first.id, 'COUNTING_PENDING');
    await transitionDeliveryNote(m, first.id, 'COUNTING');
    await updateDeliveryNoteQuantities(m, first.id, [{ id: row.id, countedQty: 3 }]);
    await expect(transitionDeliveryNote(m, first.id, 'ISSUED')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await transitionDeliveryNote(m, first.id, 'ISSUED', { reason: 'Customer took 3 units today' });
    const rem = await getOrderRemaining(m, order.id);
    expect(rem.lines[0].remainingQty).toBe(2);
    const second = await createDeliveryNoteDraft(m, { orderId: order.id });
    expect((await getDeliveryNote(m, second.id)).rows[0].requestedQty).toBe(2);
  });

  it('cancelling an issued note releases its quantity; drafts cannot be cancelled; a reason is required', async () => {
    const { order } = await orderWith(2);
    const m = await actorFor(STAFF.manager);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id });
    await expect(cancelDeliveryNote(m, id, 'too early')).rejects.toMatchObject({ code: 'CONFLICT' });
    await driveToIssued(m, id, 2);
    await expect(cancelDeliveryNote(m, id, 'no')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await cancelDeliveryNote(m, id, 'Wrong address on the note');
    expect((await getDeliveryNote(m, id)).status).toBe('CANCELLED');
    expect((await getOrderRemaining(m, order.id)).lines[0].remainingQty).toBe(2);
  });

  it('open notes can be trashed and restored; issued notes are skipped, never trashed', async () => {
    const { order } = await orderWith(2);
    const m = await actorFor(STAFF.manager);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id });
    expect(await setDeliveryNoteArchived(m, [id], true)).toEqual({ changed: 1, skipped: 0 });
    expect((await listDeliveryNotes(m, { ...LIST, view: 'trash' })).items.map((i) => i.id)).toContain(id);
    expect(await setDeliveryNoteArchived(m, [id], false)).toEqual({ changed: 1, skipped: 0 });
    await driveToIssued(m, id, 2);
    expect(await setDeliveryNoteArchived(m, [id], true)).toEqual({ changed: 0, skipped: 1 });
  });

  it('draft edits replace lines and the order is re-checked; issued notes are not edited here', async () => {
    const { order } = await orderWith(4);
    const m = await actorFor(STAFF.manager);
    const rem = await getOrderRemaining(m, order.id);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id, lines: [{ orderItemId: rem.lines[0].orderItemId, requestedQty: 1 }] });
    await updateDeliveryNoteDraft(m, id, { lines: [{ orderItemId: rem.lines[0].orderItemId, requestedQty: 3, lineNote: 'Fragile' }], generalNote: 'Call before delivery' });
    const d = await getDeliveryNote(m, id);
    expect(d.rows[0]).toMatchObject({ requestedQty: 3, lineNote: 'Fragile' });
    expect(d.note).toBe('Call before delivery');
    await driveToIssued(m, id, 3);
    await expect(updateDeliveryNoteDraft(m, id, { lines: [{ orderItemId: rem.lines[0].orderItemId, requestedQty: 1 }] })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a handed-over order cannot take a new delivery notification', async () => {
    const { order } = await orderWith(1);
    const m = await actorFor(STAFF.manager);
    await db.fulfillmentJob.update({ where: { orderId: order.id }, data: { status: 'HANDED_OVER' } });
    await expect(createDeliveryNoteDraft(m, { orderId: order.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('legacy issued notes (JSON lines only) still reduce the remaining quantity', async () => {
    const { order, item } = await orderWith(3);
    const m = await actorFor(STAFF.manager);
    await db.deliveryNote.create({
      data: {
        deliveryNoteNumber: uniq('DN-LEGACY-'),
        orderId: order.id,
        status: 'ISSUED',
        lines: [{ sku: item.sku, title: 'legacy', qty: 2 }],
        recipient: {},
        issuedById: m.id,
        createdById: m.id,
        issuedAt: new Date(),
      },
    });
    expect((await getOrderRemaining(m, order.id)).lines[0].remainingQty).toBe(1);
  });

  it('manual actions and print are audited; print changes no stock; a view-only user is refused', async () => {
    const { order, item } = await orderWith(1);
    const m = await actorFor(STAFF.manager);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id });
    const before = await stock(item.skuId);
    expect(await recordDeliveryNotePrint(m, id)).toBe(1);
    const audit = await db.auditLog.count({ where: { entityId: id, action: 'delivery_note.print' } });
    expect(audit).toBeGreaterThan(0);
    expect((await stock(item.skuId)).reservedQty).toBe(before.reservedQty);
    const noDelivery = await actorFor(STAFF.catalog);
    await expect(createDeliveryNoteDraft(noDelivery, { orderId: order.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(transitionDeliveryNote(noDelivery, id, 'PREPARATION')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('the quick-issue dispatch API counts against the remaining quantity and issues immediately', async () => {
    const { order, item } = await orderWith(2);
    const m = await actorFor(STAFF.manager);
    const dn = await issueDeliveryNote(m, { orderId: order.id, lines: [{ sku: item.sku, qty: 2 }] });
    expect(dn.status).toBe('ISSUED');
    await expect(issueDeliveryNote(m, { orderId: order.id, lines: [{ sku: item.sku, qty: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('the printable document shows quantities and no prices', async () => {
    const { order } = await orderWith(1);
    const m = await actorFor(STAFF.manager);
    const { id } = await createDeliveryNoteDraft(m, { orderId: order.id });
    const html = renderDeliveryNoteDocument([await getDeliveryNote(m, id)], 'en');
    expect(html).toContain('Delivery notification');
    expect(html).not.toMatch(/IQD|1000/);
  });
});
