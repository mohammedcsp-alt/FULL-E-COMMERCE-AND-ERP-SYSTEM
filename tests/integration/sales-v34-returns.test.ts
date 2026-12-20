import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { cancelReturn, createReturnRequest, decideReturn, draftCreditNoteForReturn, getReturn, inspectReturn, listReturns, receiveReturn } from '@/modules/sales/returns';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

/** A handed-over order with an ISSUED invoice of 3 units of one SKU. */
async function handedOverOrder() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('RT COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'rt fixture' });
  const item = await makeSku({ nameEn: uniq('RT ITEM '), physical: 50 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 3 }]);
  await db.$transaction((tx) =>
    createShipmentForHandover(tx, {
      order: { id: order.id, shippingFee: order.shippingFee, governorateId: order.governorateId, orderNumber: order.orderNumber },
      acceptedLines: order.items.map((i) => ({ skuId: i.skuId, sku: i.skuSnapshot, title: i.titleSnapshot, unitPrice: i.unitPrice, qty: i.qty })),
      courierId: courier.id,
      trackingNote: null,
      actorId: manager.id,
    }),
  );
  return { orderId: order.id, sku: item.sku, skuId: (await db.sku.findUniqueOrThrow({ where: { sku: item.sku } })).id, manager };
}

async function onHand(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).physicalOnHand;
}

/** Requested, approved by the accountant (a second person). */
async function approvedReturn(qty: number) {
  const f = await handedOverOrder();
  const ret = await createReturnRequest(f.manager, { orderId: f.orderId, reason: 'customer changed mind', lines: [{ sku: f.sku, qty }] });
  const approver = await actorFor(STAFF.accountant);
  await decideReturn(approver, ret.id, { approve: true, reason: 'within return window' });
  return { ...f, returnId: ret.id, approver };
}

describe('V3.4 sales returns (SAL-07, D-SAL-06)', () => {
  it('a request gets a return number, is limited to invoiced quantities, and needs a handover first', async () => {
    const f = await handedOverOrder();
    const ret = await createReturnRequest(f.manager, { orderId: f.orderId, reason: 'damaged parcel', lines: [{ sku: f.sku, qty: 1 }] });
    expect(ret.returnNumber).toMatch(/^RT-\d{4}-\d{6}$/);
    expect(ret.status).toBe('REQUESTED');
    await expect(createReturnRequest(f.manager, { orderId: f.orderId, reason: 'too many', lines: [{ sku: f.sku, qty: 3 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(createReturnRequest(f.manager, { orderId: f.orderId, reason: 'unknown', lines: [{ sku: 'NOT-ON-ORDER', qty: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const customer = await createActiveCustomer('LEVEL_A');
    const item = await makeSku({ nameEn: uniq('RT NOHAND '), physical: 10 });
    const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 1 }]);
    await expect(createReturnRequest(f.manager, { orderId: order.id, reason: 'not delivered', lines: [{ sku: item.sku, qty: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('the requester cannot approve their own return; a second person can', async () => {
    const f = await handedOverOrder();
    const ret = await createReturnRequest(f.manager, { orderId: f.orderId, reason: 'wrong size', lines: [{ sku: f.sku, qty: 1 }] });
    await expect(decideReturn(f.manager, ret.id, { approve: true, reason: 'self approve' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const approver = await actorFor(STAFF.accountant);
    const approved = await decideReturn(approver, ret.id, { approve: true, reason: 'checked' });
    expect(approved.status).toBe('APPROVED');
  });

  it('receipt requires approval and must state every line within the requested quantity', async () => {
    const f = await handedOverOrder();
    const ret = await createReturnRequest(f.manager, { orderId: f.orderId, reason: 'returning', lines: [{ sku: f.sku, qty: 2 }] });
    await expect(receiveReturn(f.manager, ret.id, [{ sku: f.sku, receivedQty: 2 }])).rejects.toMatchObject({ code: 'CONFLICT' });
    const approver = await actorFor(STAFF.accountant);
    await decideReturn(approver, ret.id, { approve: true, reason: 'within window' });
    await expect(receiveReturn(f.manager, ret.id, [])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(receiveReturn(f.manager, ret.id, [{ sku: f.sku, receivedQty: 3 }])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const received = await receiveReturn(f.manager, ret.id, [{ sku: f.sku, receivedQty: 1 }]);
    expect(received.status).toBe('RECEIVED');
  });

  it('GOOD goods restock exactly once; DAMAGED goods are scrapped with no stock change; the return closes', async () => {
    const f = await approvedReturn(2);
    const before = await onHand(f.skuId);
    const r = await db.salesReturn.findUniqueOrThrow({ where: { id: f.returnId } });
    await receiveReturn(f.manager, f.returnId, [{ sku: f.sku, receivedQty: 2 }]);
    await inspectReturn(f.manager, f.returnId, [{ sku: f.sku, condition: 'GOOD' }]);
    expect(await onHand(f.skuId)).toBe(before + 2);
    const movement = await db.inventoryMovement.findFirst({ where: { skuId: f.skuId, movementType: 'RETURN_RESTOCK', sourceRef: r.returnNumber } });
    expect(movement?.qtyDelta).toBe(2);
    // the same line cannot be restocked again
    await expect(inspectReturn(f.manager, f.returnId, [{ sku: f.sku, condition: 'GOOD' }])).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await onHand(f.skuId)).toBe(before + 2);
    const detail = await getReturn(f.returnId);
    expect(detail.status).toBe('CLOSED');
    expect(detail.lines[0].disposition).toBe('RESTOCKED');
  });

  it('DAMAGED goods do not touch stock', async () => {
    const f = await approvedReturn(1);
    const before = await onHand(f.skuId);
    await receiveReturn(f.manager, f.returnId, [{ sku: f.sku, receivedQty: 1 }]);
    await inspectReturn(f.manager, f.returnId, [{ sku: f.sku, condition: 'DAMAGED' }]);
    expect(await onHand(f.skuId)).toBe(before);
    const detail = await getReturn(f.returnId);
    expect(detail.lines[0].disposition).toBe('SCRAPPED');
    expect(detail.status).toBe('CLOSED');
  });

  it('a credit note is drafted once from received quantities, and the invoice is not changed', async () => {
    const f = await approvedReturn(1);
    await receiveReturn(f.manager, f.returnId, [{ sku: f.sku, receivedQty: 1 }]);
    await inspectReturn(f.manager, f.returnId, [{ sku: f.sku, condition: 'GOOD' }]);
    const invBefore = await db.salesInvoice.findFirstOrThrow({ where: { orderId: (await getReturn(f.returnId)).order.id, status: 'ISSUED' } });
    const note = await draftCreditNoteForReturn(f.manager, f.returnId);
    expect(note.status).toBe('DRAFT');
    expect(note.creditNoteNumber).toMatch(/^CN-/);
    // a second call is idempotent: it returns the same note, never a second draft
    const again = await draftCreditNoteForReturn(f.manager, f.returnId);
    expect(again.id).toBe(note.id);
    const detail = await getReturn(f.returnId);
    expect(detail.creditNote?.id).toBe(note.id);
    const invAfter = await db.salesInvoice.findUniqueOrThrow({ where: { id: invBefore.id } });
    expect(invAfter.grandTotal.toFixed(0)).toBe(invBefore.grandTotal.toFixed(0));
  });

  it('a rejected return cannot be received; only the requester can cancel a requested return', async () => {
    const f = await handedOverOrder();
    const ret = await createReturnRequest(f.manager, { orderId: f.orderId, reason: 'to reject', lines: [{ sku: f.sku, qty: 1 }] });
    const accountant = await actorFor(STAFF.accountant);
    await expect(cancelReturn(accountant, ret.id, 'not mine to cancel')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await decideReturn(accountant, ret.id, { approve: false, reason: 'outside window' });
    await expect(receiveReturn(f.manager, ret.id, [{ sku: f.sku, receivedQty: 1 }])).rejects.toMatchObject({ code: 'CONFLICT' });
    const list = await listReturns({ q: ret.returnNumber, status: 'REJECTED', page: 1, pageSize: 10 });
    expect(list.items.map((i) => i.id)).toContain(ret.id);
  });
});
