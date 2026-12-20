import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { createCreditNoteDraft } from '@/modules/sales/credit-notes';
import { createReturnRequest, decideReturn, draftCreditNoteForReturn, inspectReturn, receiveReturn } from '@/modules/sales/returns';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

async function receivedReturn() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('CONC COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'conc fixture' });
  const item = await makeSku({ nameEn: uniq('CONC ITEM '), physical: 20 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 2 }]);
  await db.$transaction((tx) =>
    createShipmentForHandover(tx, {
      order: { id: order.id, shippingFee: order.shippingFee, governorateId: order.governorateId, orderNumber: order.orderNumber },
      acceptedLines: order.items.map((i) => ({ skuId: i.skuId, sku: i.skuSnapshot, title: i.titleSnapshot, unitPrice: i.unitPrice, qty: i.qty })),
      courierId: courier.id,
      trackingNote: null,
      actorId: manager.id,
    }),
  );
  const ret = await createReturnRequest(manager, { orderId: order.id, reason: 'concurrency case', lines: [{ sku: item.sku, qty: 1 }] });
  await decideReturn(await actorFor(STAFF.accountant), ret.id, { approve: true, reason: 'approved for test' });
  await receiveReturn(manager, ret.id, [{ sku: item.sku, receivedQty: 1 }]);
  await inspectReturn(manager, ret.id, [{ sku: item.sku, condition: 'GOOD' }]);
  return { ret, manager, invoiceId: (await db.salesInvoice.findFirstOrThrow({ where: { orderId: order.id, status: 'ISSUED' } })).id };
}

describe('V3.4 credit note duplicate-draft defect (concurrency)', () => {
  it('concurrent drafts for one return create exactly one linked credit note and no orphan', async () => {
    const { ret, manager } = await receivedReturn();
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => draftCreditNoteForReturn(manager, ret.id)));
    const fulfilled = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>[];
    expect(fulfilled.length).toBe(6); // every caller gets the same note back
    const ids = new Set(fulfilled.map((r) => r.value.id));
    expect(ids.size).toBe(1);
    const notes = await db.creditNote.findMany({ where: { sourceKey: `return:${ret.id}` } });
    expect(notes).toHaveLength(1);
    const linked = await db.salesReturn.findUniqueOrThrow({ where: { id: ret.id } });
    expect(linked.creditNoteId).toBe(notes[0].id);
  });

  it('retrying a standalone draft with the same Idempotency-Key returns the same note; a different key makes a new one', async () => {
    const { manager, invoiceId } = await receivedReturn();
    const inv = await db.salesInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const line = (inv.lines as unknown as Array<{ sku: string; unitPrice: string }>)[0];
    const key = `retry-${uniq('k')}`;
    const input = { invoiceId, reason: 'duplicate submit test', lines: [{ sku: line.sku, qty: 1, amount: line.unitPrice }] };
    const [a, b] = await Promise.all([createCreditNoteDraft(manager, { ...input, idempotencyKey: key }), createCreditNoteDraft(manager, { ...input, idempotencyKey: key })]);
    expect(a.id).toBe(b.id);
    const same = await db.creditNote.count({ where: { sourceKey: `idem:${manager.id}:${key}` } });
    expect(same).toBe(1);
    const other = await createCreditNoteDraft(manager, { ...input, idempotencyKey: `${key}-2` });
    expect(other.id).not.toBe(a.id);
  });
});
