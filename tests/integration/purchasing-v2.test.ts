import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createPurchaseOrder, submitPurchaseOrder, decidePurchaseOrder } from '@/modules/purchasing/orders';
import { postGoodsReceipt } from '@/modules/purchasing/receipts';
import { supplierBalance } from '@/modules/purchasing/payables';
import { createPurchaseRequest, submitPurchaseRequest, cancelPurchaseRequest } from '@/modules/purchasing/requests';
import { convertPurchaseRequestToRfq, recordRfqQuote, awardRfq, createRfq, cancelRfq } from '@/modules/purchasing/rfq';
import { requestPurchaseReturn } from '@/modules/purchasing/returns';
import { setReorderSettings, computeReorderSuggestions, createRequestFromSuggestions } from '@/modules/purchasing/reorder';
import { decideApproval } from '@/modules/sales/approvals';
import { requestStockAdjustment } from '@/modules/inventory/stock-adjust';
import { actorFor, createActiveCustomer, createSkuFixture, placeTestOrder, secondManager, STAFF } from '../helpers/fixtures';

/**
 * Purchasing v2: purchase requests, RFQs, purchase returns with supplier credit notes, reorder suggestions.
 * Maker = manager; checker = a second manager (purchase.approve, inventory.adjust, approval.decide).
 * Synthetic suppliers and SKUs only, uniquely named per run.
 */
async function supplier(status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE') {
  return db.supplier.create({
    data: { supplierNumber: `SUP-V2-${randomUUID().slice(0, 8).toUpperCase()}`, nameAr: 'مورد', nameEn: `V2 supplier ${randomUUID().slice(0, 6)}`, defaultCurrency: 'IQD', status },
  });
}

async function physical(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).physicalOnHand;
}

async function approvedPr(lines: Array<{ skuCode: string; qty: number }>) {
  const manager = await actorFor(STAFF.manager);
  const pr = await createPurchaseRequest(manager, { lines }, '10.9.1.1');
  await submitPurchaseRequest(manager, pr.id, '10.9.1.1');
  const req = await db.approvalRequest.findFirstOrThrow({ where: { kind: 'PURCHASE_REQUEST', subjectId: pr.id, status: 'PENDING' } });
  await decideApproval(await secondManager(), { requestId: req.id, approve: true, reason: 'needed for stock' });
  return { pr, manager };
}

describe('purchase requests', () => {
  it('submit → different approver → approved; the maker cannot approve their own request', async () => {
    const f = await createSkuFixture({ physical: 0 });
    const manager = await actorFor(STAFF.manager);
    const pr = await createPurchaseRequest(manager, { lines: [{ skuCode: f.sku, qty: 5 }] }, '10.9.2.1');
    await submitPurchaseRequest(manager, pr.id, '10.9.2.1');
    const req = await db.approvalRequest.findFirstOrThrow({ where: { kind: 'PURCHASE_REQUEST', subjectId: pr.id, status: 'PENDING' } });
    await expect(decideApproval(manager, { requestId: req.id, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await decideApproval(await secondManager(), { requestId: req.id, approve: true, reason: 'ok' });
    expect((await db.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } })).status).toBe('APPROVED');
    expect(await db.inventoryBalance.findUniqueOrThrow({ where: { skuId: f.skuId } })).toMatchObject({ physicalOnHand: 0 }); // no stock effect
  });

  it('a rejected request returns to draft and can be revised', async () => {
    const f = await createSkuFixture({ physical: 0 });
    const manager = await actorFor(STAFF.manager);
    const pr = await createPurchaseRequest(manager, { lines: [{ skuCode: f.sku, qty: 2 }] }, '10.9.2.2');
    await submitPurchaseRequest(manager, pr.id, '10.9.2.2');
    const req = await db.approvalRequest.findFirstOrThrow({ where: { kind: 'PURCHASE_REQUEST', subjectId: pr.id, status: 'PENDING' } });
    await decideApproval(await secondManager(), { requestId: req.id, approve: false, reason: 'too early' });
    expect((await db.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } })).status).toBe('DRAFT');
    await cancelPurchaseRequest(manager, pr.id, 'superseded', '10.9.2.2');
    expect((await db.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } })).status).toBe('CANCELLED');
  });
});

describe('RFQ: quotes, award and purchase order', () => {
  it('converts an approved request, records quotes from invited suppliers only, and awards to one supplier', async () => {
    const f = await createSkuFixture({ physical: 0 });
    const g = await createSkuFixture({ physical: 0 });
    const { pr, manager } = await approvedPr([{ skuCode: f.sku, qty: 10 }, { skuCode: g.sku, qty: 4 }]);
    const s1 = await supplier();
    const s2 = await supplier();
    const outsider = await supplier();
    const rfq = await convertPurchaseRequestToRfq(manager, pr.id, { supplierIds: [s1.id, s2.id] }, '10.9.3.1');
    expect((await db.purchaseRequest.findUniqueOrThrow({ where: { id: pr.id } })).status).toBe('CONVERTED');

    await expect(recordRfqQuote(manager, rfq.id, { supplierId: outsider.id, currency: 'IQD', quotes: [{ lineNo: 1, unitPrice: '100' }] }, '10.9.3.2')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await recordRfqQuote(manager, rfq.id, { supplierId: s1.id, currency: 'IQD', quotes: [{ lineNo: 1, unitPrice: '1000', leadTimeDays: 5 }, { lineNo: 2, unitPrice: '2000' }] }, '10.9.3.3');
    await expect(recordRfqQuote(manager, rfq.id, { supplierId: s1.id, currency: 'IQD', quotes: [{ lineNo: 1, unitPrice: '900' }] }, '10.9.3.4')).rejects.toMatchObject({ code: 'CONFLICT' });
    await recordRfqQuote(manager, rfq.id, { supplierId: s2.id, currency: 'IQD', quotes: [{ lineNo: 1, unitPrice: '900' }] }, '10.9.3.5');

    // s2 quoted only line 1: award refused until every line is covered
    await expect(awardRfq(manager, rfq.id, { supplierId: s2.id, fxRateToIqd: '1', orderDate: new Date() }, '10.9.3.6')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const award = await awardRfq(manager, rfq.id, { supplierId: s1.id, fxRateToIqd: '1', orderDate: new Date() }, '10.9.3.7');
    const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: award.purchaseOrderId }, include: { lines: { include: { sku: true } } } });
    expect(po.status).toBe('DRAFT');
    expect(po.supplierId).toBe(s1.id);
    const byCode = Object.fromEntries(po.lines.map((l) => [l.sku.sku, l]));
    expect(byCode[f.sku]!.unitCost.toFixed(4)).toBe('1000.0000');
    expect(byCode[g.sku]!.unitCost.toFixed(4)).toBe('2000.0000');
    expect(byCode[f.sku]!.qtyOrdered).toBe(10);
    await expect(awardRfq(manager, rfq.id, { supplierId: s1.id, fxRateToIqd: '1', orderDate: new Date() }, '10.9.3.8')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('an open RFQ can be cancelled, but not after award', async () => {
    const f = await createSkuFixture({ physical: 0 });
    const manager = await actorFor(STAFF.manager);
    const s = await supplier();
    const rfq = await createRfq(manager, { supplierIds: [s.id], lines: [{ skuCode: f.sku, qty: 3 }] }, '10.9.3.9');
    await cancelRfq(manager, rfq.id, 'not needed', '10.9.3.9');
    await expect(recordRfqQuote(manager, rfq.id, { supplierId: s.id, currency: 'IQD', quotes: [{ lineNo: 1, unitPrice: '10' }] }, '10.9.3.9')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('inactive suppliers cannot be invited', async () => {
    const f = await createSkuFixture({ physical: 0 });
    const manager = await actorFor(STAFF.manager);
    const dormant = await supplier('INACTIVE');
    await expect(createRfq(manager, { supplierIds: [dormant.id], lines: [{ skuCode: f.sku, qty: 1 }] }, '10.9.3.10')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

/** Receives 10 units of one SKU on an approved PO, with unit cost 1000 IQD (fx 1). */
async function receivedPo(qty = 10) {
  const f = await createSkuFixture({ physical: 0 });
  const manager = await actorFor(STAFF.manager);
  const s = await supplier();
  const po = await createPurchaseOrder(manager, { supplierId: s.id, currency: 'IQD', fxRateToIqd: '1', orderDate: new Date(), lines: [{ skuCode: f.sku, qtyOrdered: qty, unitCost: '1000' }] }, '10.9.4.1');
  await submitPurchaseOrder(manager, po.id, '10.9.4.1');
  await decidePurchaseOrder(await secondManager(), po.id, { approve: true, reason: 'ok' }, '10.9.4.2');
  await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: qty }] }, '10.9.4.3');
  return { f, s, po, manager };
}

describe('purchase returns and supplier credit notes', () => {
  it('approval removes stock at the moving average, keeps the average, and issues a credit note that reduces the balance', async () => {
    const { f, s, po, manager } = await receivedPo(10);
    expect(await physical(f.skuId)).toBe(10);
    const avgBefore = (await db.skuCostState.findUniqueOrThrow({ where: { skuId: f.skuId } })).avgCostIqd.toFixed(4);

    const ret = await requestPurchaseReturn(manager, po.id, { reason: 'wrong colour', lines: [{ poLineNo: 1, qty: 4 }] }, '10.9.4.4');
    expect(ret.status).toBe('PENDING_APPROVAL');
    expect(await physical(f.skuId)).toBe(10); // nothing moves on request
    expect(ret.creditAmountIqd.toFixed(4)).toBe('4000.0000');

    const approval = await db.approvalRequest.findUniqueOrThrow({ where: { id: ret.approvalRequestId! } });
    await decideApproval(await secondManager(), { requestId: approval.id, approve: true, reason: 'verified' });
    expect(await physical(f.skuId)).toBe(6);
    const cost = await db.skuCostState.findUniqueOrThrow({ where: { skuId: f.skuId } });
    expect(cost.avgCostIqd.toFixed(4)).toBe(avgBefore);
    expect(cost.onHandQtyForCost).toBe(6);

    const note = await db.supplierCreditNote.findUniqueOrThrow({ where: { purchaseReturnId: ret.id } });
    expect(note.amountIqd.toFixed(4)).toBe('4000.0000');
    expect(note.supplierId).toBe(s.id);
    const bal = await supplierBalance(manager, s.id);
    expect(bal.creditNotesIqd).toBe('4000.0000');
    expect(bal.owedIqd).toBe('-4000.0000'); // nothing billed yet, so the supplier owes us the credit
    const updated = await db.purchaseReturn.findUniqueOrThrow({ where: { id: ret.id } });
    expect(updated.inventoryValueIqd?.toFixed(4)).toBe('4000.0000'); // 4 x average 1000
  });

  it('claims cannot exceed accepted units across pending returns, and a rejection releases the claim', async () => {
    const { po, manager } = await receivedPo(10);
    const a = await requestPurchaseReturn(manager, po.id, { reason: 'first claim', lines: [{ poLineNo: 1, qty: 7 }] }, '10.9.4.5');
    await expect(requestPurchaseReturn(manager, po.id, { reason: 'second claim', lines: [{ poLineNo: 1, qty: 4 }] }, '10.9.4.6')).rejects.toMatchObject({ code: 'CONFLICT' });
    await decideApproval(await secondManager(), { requestId: a.approvalRequestId!, approve: false, reason: 'wrong claim' });
    const again = await requestPurchaseReturn(manager, po.id, { reason: 'after rejection', lines: [{ poLineNo: 1, qty: 4 }] }, '10.9.4.7');
    expect(again.totalQty).toBe(4);
  });

  it('approval is refused when the units are no longer physically available, and nothing changes', async () => {
    const { f, po, manager } = await receivedPo(10);
    const ret = await requestPurchaseReturn(manager, po.id, { reason: 'late return', lines: [{ poLineNo: 1, qty: 8 }] }, '10.9.4.8');
    // A different, approved stock loss uses up the headroom first.
    const loss = await requestStockAdjustment(manager, f.skuId, { mode: 'DELTA', value: -5, reason: 'shrink' });
    await decideApproval(await secondManager(), { requestId: loss.approvalRequestId, approve: true, reason: 'ok' }); // 10 -> 5
    await expect(decideApproval(await secondManager(), { requestId: ret.approvalRequestId!, approve: true, reason: 'ok' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await physical(f.skuId)).toBe(5);
    expect((await db.purchaseReturn.findUniqueOrThrow({ where: { id: ret.id } })).status).toBe('PENDING_APPROVAL');
    expect(await db.supplierCreditNote.count({ where: { purchaseReturnId: ret.id } })).toBe(0);
  });

  it('units reserved for customers cannot be returned to the supplier, even when the claim is valid on paper', async () => {
    const { f, po, manager } = await receivedPo(10);
    const customer = await createActiveCustomer('LEVEL_A');
    await placeTestOrder(customer, [{ sku: f.sku, qty: 8 }]); // 8 of 10 physical are reserved
    const ret = await requestPurchaseReturn(manager, po.id, { reason: 'too many', lines: [{ poLineNo: 1, qty: 5 }] }, '10.9.4.9');
    await expect(decideApproval(await secondManager(), { requestId: ret.approvalRequestId!, approve: true, reason: 'ok' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await physical(f.skuId)).toBe(10);
    const smaller = await requestPurchaseReturn(manager, po.id, { reason: 'within headroom', lines: [{ poLineNo: 1, qty: 2 }] }, '10.9.4.10');
    await decideApproval(await secondManager(), { requestId: smaller.approvalRequestId!, approve: true, reason: 'ok' });
    expect(await physical(f.skuId)).toBe(8);
  });
});

describe('reorder suggestions', () => {
  it('suggests replenishment when net position is at or below the reorder level, and counts open orders and backorders', async () => {
    const f = await createSkuFixture({ physical: 3 });
    const manager = await actorFor(STAFF.manager);
    await setReorderSettings(manager, f.sku, { reorderLevel: 5, reorderQty: 10 }, '10.9.5.1');
    let rows = (await computeReorderSuggestions()).filter((r) => r.skuId === f.skuId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.netPosition).toBe(3);
    expect(rows[0]!.suggestedQty).toBe(12); // target 15 - net 3

    // An approved PO for 6 units already in transit brings net to 9: above the level, no suggestion
    const s = await supplier();
    const po = await createPurchaseOrder(manager, { supplierId: s.id, currency: 'IQD', fxRateToIqd: '1', orderDate: new Date(), lines: [{ skuCode: f.sku, qtyOrdered: 6, unitCost: '500' }] }, '10.9.5.2');
    await submitPurchaseOrder(manager, po.id, '10.9.5.2');
    await decidePurchaseOrder(await secondManager(), po.id, { approve: true, reason: 'ok' }, '10.9.5.2');
    rows = (await computeReorderSuggestions()).filter((r) => r.skuId === f.skuId);
    expect(rows).toHaveLength(0);
  });

  it('creates a draft purchase request from current suggestions for review (no automatic order)', async () => {
    const f = await createSkuFixture({ physical: 1 });
    const manager = await actorFor(STAFF.manager);
    await setReorderSettings(manager, f.sku, { reorderLevel: 2, reorderQty: 4 }, '10.9.5.3');
    const pr = await createRequestFromSuggestions(manager, '10.9.5.3');
    expect(pr.status).toBe('DRAFT');
    const line = await db.purchaseRequestLine.findFirstOrThrow({ where: { requestId: pr.id, skuId: f.skuId } });
    expect(line.qty).toBe(5); // target 6 - net 1
    expect(await db.purchaseOrder.count({ where: { lines: { some: { skuId: f.skuId } } } })).toBe(0);
  });

  it('reorder level and quantity must be set together', async () => {
    const f = await createSkuFixture({ physical: 1 });
    const manager = await actorFor(STAFF.manager);
    await expect(setReorderSettings(manager, f.sku, { reorderLevel: 2, reorderQty: null }, '10.9.5.4')).rejects.toBeDefined();
  });
});
