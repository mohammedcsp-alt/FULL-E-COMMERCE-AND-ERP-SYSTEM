import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { actorFor, createActiveCustomer, createSkuFixture, placeTestOrder, skuRow, STAFF } from '../helpers/fixtures';
import { assignJob, startPicking, submitPick, startChecking, submitCheck, startPacking, addPackage, finishPacking, handOver, recordParcelScan } from '@/modules/fulfillment/service';
import { createReturnRequest, decideReturn, receiveReturn, inspectReturn } from '@/modules/sales/returns';
import {
  cancelDeliveryNote,
  createDeliveryNoteDraft,
  getDeliveryNote,
  recordDeliveryNotePrint,
  transitionDeliveryNote,
  updateDeliveryNoteQuantities,
} from '@/modules/sales/delivery-notes';
import { loadRelatedOperations, orderCoverage, relatedVisibility, deliveryOperationsSummary } from '@/modules/sales/delivery-note-links';

/**
 * Delivery notifications integrated with fulfilment, parcels, shipments, returns, invoices and reports (04).
 * Records are created through the real services. A delivery note must never move stock, create an invoice or post money.
 */

async function counts(orderId: string, skuId: string) {
  const [movements, invoices, payments, notes, balance, order] = await Promise.all([
    db.inventoryMovement.count({ where: { skuId } }),
    db.salesInvoice.count({ where: { orderId } }),
    db.paymentAllocation.count({ where: { invoice: { orderId } } }),
    db.creditNote.count({ where: { order: { id: orderId } } }),
    db.inventoryBalance.findUniqueOrThrow({ where: { skuId } }),
    db.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } }),
  ]);
  return { movements, invoices, payments, notes, physical: balance.physicalOnHand, reserved: balance.reservedQty, orderStatus: order.status };
}

/** Walks a note to ISSUED. The counted quantity may be below the requested quantity (partial), which needs a reason. */
async function issueNote(m: CurrentUser, noteId: string, counted: number, reason?: string) {
  const d = await getDeliveryNote(m, noteId);
  const row = d.rows[0];
  await transitionDeliveryNote(m, noteId, 'PREPARATION');
  await updateDeliveryNoteQuantities(m, noteId, [{ id: row.id, preparedQty: counted }]);
  await transitionDeliveryNote(m, noteId, 'COUNTING_PENDING');
  await transitionDeliveryNote(m, noteId, 'COUNTING');
  await updateDeliveryNoteQuantities(m, noteId, [{ id: row.id, countedQty: counted }]);
  await transitionDeliveryNote(m, noteId, 'ISSUED', reason ? { reason } : {});
}

/** Runs an existing order through picking, checking, packing (one parcel) and handover to a courier. */
async function fulfilOrder(orderId: string, courierName: string) {
  const job = await db.fulfillmentJob.findUniqueOrThrow({ where: { orderId }, include: { lines: true } });
  const manager = await actorFor(STAFF.manager);
  const picker = await actorFor(STAFF.picker);
  const checker = await actorFor(STAFF.checker);
  const packer = await actorFor(STAFF.packer);
  await assignJob(manager, { jobId: job.id, pickerId: picker.id, checkerId: checker.id });
  await startPicking(picker, job.id);
  const pickLines = job.lines.map((l) => ({ pickLineId: l.id, pickedQty: l.requestedQty }));
  await submitPick(picker, job.id, pickLines);
  await startChecking(checker, job.id);
  await submitCheck(checker, job.id, pickLines.map((p) => ({ pickLineId: p.pickLineId, checkedQty: p.pickedQty })));
  await startPacking(packer, job.id);
  await addPackage(packer, job.id, { weightGrams: 900 });
  await finishPacking(packer, job.id);
  for (const p of await db.package.findMany({ where: { jobId: job.id } })) {
    await recordParcelScan(packer, p.parcelBarcode!, '10.12.2.2');
  }
  const courier = await db.courier.findUniqueOrThrow({ where: { name: courierName } });
  const result = await handOver(packer, job.id, { courierId: courier.id, trackingNote: 'TRK-LINK-1' });
  return { jobId: job.id, shipmentId: result.shipmentId };
}

describe('Delivery notifications: operational links, coverage and reports (04)', () => {
  it('partial delivery: coverage is accurate, handover links parcels, shipment and returns, and no money or stock is posted by the note', async () => {
    const fx = await createSkuFixture({ physical: 30, prices: { LEVEL_A: 1000 } });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: fx.sku, qty: 4 }]);
    const manager = await actorFor(STAFF.manager);
    const accountant = await actorFor(STAFF.accountant);

    const before = await counts(order.id, fx.skuId);
    const note = await createDeliveryNoteDraft(manager, { orderId: order.id });
    const printed = await recordDeliveryNotePrint(manager, note.id);
    expect(printed).toBeGreaterThanOrEqual(0);
    await issueNote(manager, note.id, 2, 'two units ready, two follow later');
    const afterIssue = await counts(order.id, fx.skuId);
    // Creating, printing and issuing the note: no stock movement, no invoice, no payment, no credit note, same order status.
    expect(afterIssue).toEqual(before);

    const coverage = await orderCoverage(order.id);
    expect(coverage).toMatchObject({ state: 'PARTIAL', orderedQty: 4, deliveredQty: 2, outstandingQty: 2 });

    const { shipmentId } = await fulfilOrder(order.id, 'Synthetic Courier One');
    const related = await loadRelatedOperations(manager, order.id);
    expect(related.fulfillment).toMatchObject({ status: 'HANDED_OVER', parcelsScanned: 1 });
    expect(related.fulfillment!.parcels[0].parcelBarcode).toMatch(/^PKG-/);
    expect(related.shipment).toMatchObject({ id: shipmentId, courierName: 'Synthetic Courier One', deliveryStatus: 'HANDED_OVER', trackingNote: 'TRK-LINK-1' });
    expect(related.invoices).toHaveLength(1);
    expect(related.invoices[0].status).toBe('ISSUED');
    // Handover moves stock and creates the invoice exactly once, and does not change the note's quantities.
    const afterHandover = await counts(order.id, fx.skuId);
    expect(afterHandover.invoices).toBe(1);
    expect(afterHandover.physical).toBe(before.physical - 4);
    expect(afterHandover.orderStatus).toBe(before.orderStatus);
    expect((await orderCoverage(order.id)).deliveredQty).toBe(2);

    // A return of the delivered unit appears in the related records and does not change the delivered quantity.
    const ret = await createReturnRequest(manager, { orderId: order.id, reason: 'customer return', lines: [{ sku: fx.sku, qty: 1 }] });
    await decideReturn(accountant, ret.id, { approve: true, reason: 'within policy' });
    await receiveReturn(manager, ret.id, [{ sku: fx.sku, receivedQty: 1 }]);
    await inspectReturn(manager, ret.id, [{ sku: fx.sku, condition: 'GOOD' }]);
    const afterReturn = await loadRelatedOperations(manager, order.id);
    expect(afterReturn.returns).toEqual([expect.objectContaining({ id: ret.id, requestedQty: 1, receivedQty: 1 })]);
    expect(afterReturn.coverage.deliveredQty).toBe(2);
  });

  it('full delivery: the note reaches full coverage, a second note for the same scope is refused, and cancelling releases nothing financial', async () => {
    const fx = await createSkuFixture({ physical: 20, prices: { LEVEL_A: 1000 } });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: fx.sku, qty: 3 }]);
    const manager = await actorFor(STAFF.manager);
    const before = await counts(order.id, fx.skuId);

    const note = await createDeliveryNoteDraft(manager, { orderId: order.id });
    await expect(createDeliveryNoteDraft(manager, { orderId: order.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await issueNote(manager, note.id, 3);
    expect(await orderCoverage(order.id)).toMatchObject({ state: 'FULL', deliveredQty: 3, outstandingQty: 0 });
    await expect(createDeliveryNoteDraft(manager, { orderId: order.id })).rejects.toMatchObject({ code: 'CONFLICT' });

    await cancelDeliveryNote(manager, note.id, 'issued in error');
    expect(await orderCoverage(order.id)).toMatchObject({ state: 'NONE', deliveredQty: 0 });
    const after = await counts(order.id, fx.skuId);
    expect(after).toEqual(before);
  });

  it('a user without fulfilment or finance permissions sees the note but none of the operational records', async () => {
    const fx = await createSkuFixture({ physical: 10, prices: { LEVEL_A: 1000 } });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: fx.sku, qty: 1 }]);
    const manager = await actorFor(STAFF.manager);
    const viewer = { ...manager, permissions: new Set([PERMISSIONS.DELIVERY_NOTE_VIEW]) } as unknown as CurrentUser;
    expect(relatedVisibility(viewer)).toEqual({ fulfillment: false, shipment: false, returns: false, invoices: false });
    const related = await loadRelatedOperations(viewer, order.id);
    expect(related.fulfillment).toBeNull();
    expect(related.shipment).toBeNull();
    expect(related.returns).toEqual([]);
    expect(related.invoices).toEqual([]);
    expect(related.coverage.state).toBe('NONE');
  });

  it('every write leaves an audit entry, and the report summary counts notes and full or partial orders', async () => {
    const fx = await createSkuFixture({ physical: 20, prices: { LEVEL_A: 1000 } });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: fx.sku, qty: 2 }]);
    const manager = await actorFor(STAFF.manager);
    const note = await createDeliveryNoteDraft(manager, { orderId: order.id });
    await recordDeliveryNotePrint(manager, note.id);
    await issueNote(manager, note.id, 1, 'one unit only');

    const actions = (await db.auditLog.findMany({ where: { entityType: 'delivery_note', entityId: note.id }, select: { action: true } })).map((a) => a.action);
    // The staged workflow audits each move and quantity change; the quick-issue path audits as delivery_note.issued.
    expect(actions).toEqual(expect.arrayContaining(['delivery_note.create', 'delivery_note.transition', 'delivery_note.quantities', 'delivery_note.print']));

    const summary = await deliveryOperationsSummary(null, null, customer.userId);
    expect(summary).toMatchObject({ issuedNotes: 1, ordersPartiallyDelivered: 1, ordersFullyDelivered: 0 });
    expect(summary.notesByStatus.ISSUED).toBe(1);
  });

  it('the stored SKU snapshot is still what the note shows, so the register matches the order', async () => {
    const fx = await createSkuFixture({ physical: 5, prices: { LEVEL_A: 1000 } });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: fx.sku, qty: 1 }]);
    const manager = await actorFor(STAFF.manager);
    const note = await createDeliveryNoteDraft(manager, { orderId: order.id });
    const d = await getDeliveryNote(manager, note.id);
    expect(d.order.id).toBe(order.id);
    expect(d.rows[0].sku).toBe((await skuRow(fx.sku)).sku);
  });
});
