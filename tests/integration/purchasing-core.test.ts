import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/passwords';
import type { CurrentUser } from '@/lib/session';
import { createPurchaseOrder, submitPurchaseOrder, decidePurchaseOrder, addPurchaseExpense, cancelPurchaseOrder, getPurchaseOrder } from '@/modules/purchasing/orders';
import { postGoodsReceipt } from '@/modules/purchasing/receipts';
import { recordSupplierInvoice, requestSupplierPayment, supplierBalance } from '@/modules/purchasing/payables';
import { decideApproval } from '@/modules/sales/approvals';
import { actorFor, createSkuFixture, STAFF, uniquePhone } from '../helpers/fixtures';

/**
 * Purchasing core: PO lifecycle, landed cost, partial and idempotent receiving, moving weighted average cost,
 * supplier bills and maker-checker payments. Synthetic supplier and SKUs. Maker = manager; checker = a second
 * staff account holding the manager's permissions (only the MANAGER role holds purchase.approve in the seed).
 */
async function supplier() {
  return db.supplier.create({
    data: { supplierNumber: `SUP-T-${randomUUID().slice(0, 8).toUpperCase()}`, nameAr: 'مورد اختبار', nameEn: `Test supplier ${randomUUID().slice(0, 6)}`, defaultCurrency: 'IQD', status: 'ACTIVE' },
  });
}

async function checkerActor(): Promise<CurrentUser> {
  const manager = await actorFor(STAFF.manager);
  const user = await db.user.create({ data: { phone: uniquePhone(), passwordHash: await hashPassword('Checker-test-1'), userType: 'STAFF', status: 'ACTIVE', fullNameEn: 'Second approver' } });
  return { ...manager, id: user.id, permissions: new Set(manager.permissions) };
}

async function physical(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).physicalOnHand;
}

async function approvedPo(lines: Array<{ skuCode: string; qtyOrdered: number; unitCost: string }>, currency = 'IQD', fx = '1') {
  const manager = await actorFor(STAFF.manager);
  const s = await supplier();
  const po = await createPurchaseOrder(manager, { supplierId: s.id, currency, fxRateToIqd: fx, orderDate: new Date(), lines: lines.map((l) => ({ ...l })) }, '10.7.1.1');
  await submitPurchaseOrder(manager, po.id, '10.7.1.1');
  await decidePurchaseOrder(await checkerActor(), po.id, { approve: true, reason: 'checked against quote' }, '10.7.1.2');
  return { po, supplierId: s.id, manager };
}

describe('purchase order lifecycle', () => {
  it('the creator cannot approve their own order; approval by another user is required before receiving', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const manager = await actorFor(STAFF.manager);
    const s = await supplier();
    const po = await createPurchaseOrder(manager, { supplierId: s.id, currency: 'IQD', fxRateToIqd: '1', orderDate: new Date(), lines: [{ skuCode: fx.sku, qtyOrdered: 5, unitCost: '100' }] }, '10.7.1.3');
    await expect(postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 1 }] }, null)).rejects.toMatchObject({ code: 'CONFLICT' });
    await submitPurchaseOrder(manager, po.id, '10.7.1.3');
    await expect(decidePurchaseOrder(manager, po.id, { approve: true, reason: 'self approval attempt' }, null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await decidePurchaseOrder(await checkerActor(), po.id, { approve: true, reason: 'ok' }, null);
    expect((await getPurchaseOrder(manager, po.id)).status).toBe('APPROVED');
  });

  it('cancellation is refused after goods are received', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const { po, manager } = await approvedPo([{ skuCode: fx.sku, qtyOrdered: 4, unitCost: '50' }]);
    await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 1 }] }, null);
    await expect(cancelPurchaseOrder(manager, po.id, 'changed my mind', null)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('goods receipts: inspection, partial receiving, idempotency, costing', () => {
  it('splits accepted, rejected and damaged; only accepted enters stock; partial then complete', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const { po, manager } = await approvedPo([{ skuCode: fx.sku, qtyOrdered: 10, unitCost: '100' }]);
    const key = `gr-${randomUUID()}`;
    const first = await postGoodsReceipt(manager, po.id, { idempotencyKey: key, lines: [{ lineNo: 1, qtyReceived: 4, qtyRejected: 1, qtyDamaged: 1 }] }, null);
    expect(first.replayed).toBe(false);
    expect(await physical(fx.skuId)).toBe(2);
    expect((await getPurchaseOrder(manager, po.id)).status).toBe('PARTIALLY_RECEIVED');

    // Same key again: no second receipt, no second stock movement.
    const replay = await postGoodsReceipt(manager, po.id, { idempotencyKey: key, lines: [{ lineNo: 1, qtyReceived: 4, qtyRejected: 1, qtyDamaged: 1 }] }, null);
    expect(replay).toMatchObject({ receiptId: first.receiptId, replayed: true });
    expect(await physical(fx.skuId)).toBe(2);

    // Over-receiving the remaining 6 is refused.
    await expect(postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 7 }] }, null)).rejects.toMatchObject({ code: 'CONFLICT' });

    await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 6 }] }, null);
    expect(await physical(fx.skuId)).toBe(8);
    expect((await getPurchaseOrder(manager, po.id)).status).toBe('RECEIVED');
    const moves = await db.inventoryMovement.count({ where: { skuId: fx.skuId, movementType: 'PURCHASE_RECEIPT' } });
    expect(moves).toBe(2);
  });

  it('allocates landed expenses so each unit carries one landed cost; expenses lock after receiving', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const { po, manager } = await approvedPo([{ skuCode: fx.sku, qtyOrdered: 10, unitCost: '100' }]);
    await addPurchaseExpense(manager, po.id, { type: 'FREIGHT', currency: 'IQD', amountForeign: '1000', rateToIqd: '1', allocation: 'ITEM_VALUE' }, null);
    await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 10 }] }, null);
    const line = await db.goodsReceiptLine.findFirstOrThrow({ where: { skuId: fx.skuId } });
    // (10 x 100 purchase + 1000 freight) / 10 = 200 per unit landed; purchase unit 100.
    expect(line.unitLandedCostIqd.toString()).toBe('200');
    expect(line.unitCostIqd.toString()).toBe('100');
    const cost = await db.skuCostState.findUniqueOrThrow({ where: { skuId: fx.skuId } });
    expect(cost.avgCostIqd.toString()).toBe('200');
    await expect(addPurchaseExpense(manager, po.id, { type: 'CUSTOMS', currency: 'IQD', amountForeign: '5', rateToIqd: '1' }, null)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejected units do not enter the weighted average; only accepted units write cost history', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const { po, manager } = await approvedPo([{ skuCode: fx.sku, qtyOrdered: 20, unitCost: '10' }]);
    await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 10 }] }, null);
    await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 10, qtyRejected: 10 }] }, null);
    const history = await db.purchaseCostHistory.findMany({ where: { skuId: fx.skuId }, orderBy: { occurredAt: 'asc' } });
    expect(history.map((h) => h.qtyAccepted)).toEqual([10]);
    expect(history[0]!.newAvgCostIqd.toString()).toBe('10');
    const cost = await db.skuCostState.findUniqueOrThrow({ where: { skuId: fx.skuId } });
    expect(cost.onHandQtyForCost).toBe(10);
    expect(cost.avgCostIqd.toString()).toBe('10');
    expect(await physical(fx.skuId)).toBe(10);
  });
});

describe('supplier bills and maker-checker payments', () => {
  it('a payment needs a different approver, cannot exceed a bill, and reduces the balance', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const { po, supplierId, manager } = await approvedPo([{ skuCode: fx.sku, qtyOrdered: 2, unitCost: '500' }]);
    await postGoodsReceipt(manager, po.id, { idempotencyKey: `gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 2 }] }, null);
    const bill = await recordSupplierInvoice(manager, { supplierId, purchaseOrderId: po.id, supplierInvoiceNo: `INV-${randomUUID().slice(0, 6)}`, currency: 'IQD', rateToIqd: '1', amountForeign: '1000', issuedOn: new Date() }, null);
    expect((await supplierBalance(manager, supplierId)).owedIqd).toBe('1000.0000');

    const req = await requestSupplierPayment(manager, { supplierId, currency: 'IQD', rateToIqd: '1', amountForeign: '600', paidOn: new Date(), idempotencyKey: `pay-${randomUUID()}`, reason: 'first instalment', allocations: [{ invoiceId: bill.id, amountIqd: '600' }] }, null);
    // Nothing is paid yet: the maker cannot approve, and the balance is unchanged.
    await expect(decideApproval(manager, { requestId: req.id, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await supplierBalance(manager, supplierId)).owedIqd).toBe('1000.0000');

    await decideApproval(await checkerActor(), { requestId: req.id, approve: true, reason: 'approved' });
    expect((await supplierBalance(manager, supplierId)).owedIqd).toBe('400.0000');

    // Paying more than what is still owed on this bill is refused at approval time.
    const over = await requestSupplierPayment(manager, { supplierId, currency: 'IQD', rateToIqd: '1', amountForeign: '500', paidOn: new Date(), idempotencyKey: `pay-${randomUUID()}`, reason: 'too much', allocations: [{ invoiceId: bill.id, amountIqd: '500' }] }, null);
    await expect(decideApproval(await checkerActor(), { requestId: over.id, approve: true, reason: 'check' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await supplierBalance(manager, supplierId)).owedIqd).toBe('400.0000');
  });

  it('a duplicate bill number for the same supplier is refused', async () => {
    const fx = await createSkuFixture({ physical: 0 });
    const { supplierId, manager } = await approvedPo([{ skuCode: fx.sku, qtyOrdered: 1, unitCost: '1' }]);
    const no = `DUP-${randomUUID().slice(0, 6)}`;
    await recordSupplierInvoice(manager, { supplierId, supplierInvoiceNo: no, currency: 'IQD', rateToIqd: '1', amountForeign: '10', issuedOn: new Date() }, null);
    await expect(recordSupplierInvoice(manager, { supplierId, supplierInvoiceNo: no, currency: 'IQD', rateToIqd: '1', amountForeign: '10', issuedOn: new Date() }, null)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
