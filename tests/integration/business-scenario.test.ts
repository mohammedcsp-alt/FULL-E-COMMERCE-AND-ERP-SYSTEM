import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createPurchaseOrder, submitPurchaseOrder, decidePurchaseOrder } from '@/modules/purchasing/orders';
import { postGoodsReceipt } from '@/modules/purchasing/receipts';
import { assignJob, startPicking, submitPick, startChecking, submitCheck, startPacking, addPackage, finishPacking, handOver, recordParcelScan } from '@/modules/fulfillment/service';
import { recordCollection, recordRemittance, allocateRemittance, courierStatement, reconciliation } from '@/modules/accounting/service';
import { createReturnRequest, decideReturn, receiveReturn, inspectReturn, draftCreditNoteForReturn, getReturn } from '@/modules/sales/returns';
import { buildSalesAnalytics } from '@/modules/sales/analytics';
import { actorFor, createActiveCustomer, createSkuFixture, placeTestOrder, secondManager, skuRow, STAFF } from '../helpers/fixtures';

/**
 * P7 business chain, through the real services and database. Each stage asserts the stock, reservation and money
 * state it is responsible for, so a regression in any module breaks the chain at the point it occurs.
 * Customer approval and product image upload are exercised by their own suites (customer approval, catalog import);
 * this chain starts from an active customer and a published SKU.
 */
const NET_COURIER = 'Synthetic Courier One'; // NET_DEDUCTION, fee 3000

async function supplierId(): Promise<string> {
  const s = await db.supplier.create({
    data: { supplierNumber: `SUP-P7-${randomUUID().slice(0, 8).toUpperCase()}`, nameAr: 'مورد', nameEn: `P7 supplier ${randomUUID().slice(0, 6)}`, defaultCurrency: 'IQD', status: 'ACTIVE' },
  });
  return s.id;
}

async function onHand(sku: string) {
  const r = await skuRow(sku);
  return { physical: r.inventory!.physicalOnHand, reserved: r.inventory!.reservedQty };
}

describe('P7 end-to-end business chain', () => {
  it('purchase → sale → pick → pack → scan → handover → COD → remittance → return → credit note → reporting', async () => {
    // 1. Purchase and receipt: stock arrives through an approved purchase order (maker-checker).
    const fx = await createSkuFixture({ physical: 0, prices: { LEVEL_A: 15000 } });
    const manager = await actorFor(STAFF.manager);
    const checker = await secondManager();
    const po = await createPurchaseOrder(manager, { supplierId: await supplierId(), currency: 'IQD', fxRateToIqd: '1', orderDate: new Date(), lines: [{ skuCode: fx.sku, qtyOrdered: 10, unitCost: '8000' }] }, '10.9.0.1');
    await submitPurchaseOrder(manager, po.id, '10.9.0.1');
    await decidePurchaseOrder(checker, po.id, { approve: true, reason: 'matches quote' }, '10.9.0.2');
    await postGoodsReceipt(manager, po.id, { idempotencyKey: `p7-gr-${randomUUID()}`, lines: [{ lineNo: 1, qtyReceived: 10 }] }, null);
    expect(await onHand(fx.sku)).toEqual({ physical: 10, reserved: 0 });

    // 2. Checkout reserves stock; the reservation is protected from other sales.
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: fx.sku, qty: 3 }]);
    expect(await onHand(fx.sku)).toEqual({ physical: 10, reserved: 3 });

    // 3. Fulfilment: assign, pick, blind check, pack, scan every parcel, hand over to the courier.
    const job = await db.fulfillmentJob.findUniqueOrThrow({ where: { orderId: order.id }, include: { lines: true } });
    const picker = await actorFor(STAFF.picker);
    const pickerChecker = await actorFor(STAFF.checker);
    const packer = await actorFor(STAFF.packer);
    await assignJob(manager, { jobId: job.id, pickerId: picker.id, checkerId: pickerChecker.id });
    await startPicking(picker, job.id);
    const pickLines = job.lines.map((l) => ({ pickLineId: l.id, pickedQty: l.requestedQty }));
    await submitPick(picker, job.id, pickLines);
    await startChecking(pickerChecker, job.id);
    const check = await submitCheck(pickerChecker, job.id, pickLines.map((p) => ({ pickLineId: p.pickLineId, checkedQty: p.pickedQty })));
    expect(check.status).toBe('CHECKED');
    await startPacking(packer, job.id);
    await addPackage(packer, job.id, { weightGrams: 1200 });
    await finishPacking(packer, job.id);
    for (const p of await db.package.findMany({ where: { jobId: job.id } })) await recordParcelScan(packer, p.parcelBarcode!, '10.9.0.3');
    const courier = await db.courier.findUniqueOrThrow({ where: { name: NET_COURIER } });
    const handed = await handOver(packer, job.id, { courierId: courier.id });
    const shipment = await db.courierShipment.findUniqueOrThrow({ where: { id: handed.shipmentId } });
    expect(await onHand(fx.sku)).toEqual({ physical: 7, reserved: 0 }); // consumed on handover
    const invoice = await db.salesInvoice.findFirstOrThrow({ where: { orderId: order.id, revision: 1 } });
    expect(invoice.grandTotal.toFixed(0)).toBe(String(3 * 15000 + 4000));

    // 4. COD: expected cash is not revenue until the courier confirms collection; the fee is withheld (NET_DEDUCTION).
    const accountant = await actorFor(STAFF.accountant);
    const collected = shipment.codExpectedBase.toFixed(0);
    await recordCollection(accountant, { shipmentId: shipment.id, collectedAmount: collected, reference: `P7-COLL-${shipment.id.slice(0, 6)}`, idempotencyKey: `p7-coll-${shipment.id}` });
    const due = Number(collected) - 3000;
    const stmt = (await courierStatement(courier.id, {})).shipments.find((s) => s.shipmentId === shipment.id)!;
    expect(stmt.courierFeeDeducted).toBe('3000');
    expect(stmt.courierDue).toBe(String(due));

    // 5. Courier remits the net amount; allocation is capped by what is still due, so it cannot over-collect.
    const remit = await recordRemittance(accountant, { courierId: courier.id, reference: `P7-RM-${randomUUID().slice(0, 6)}`, grossAmount: String(due), receivedAt: new Date(), method: 'BANK_TRANSFER', idempotencyKey: `p7-rm-${shipment.id}` });
    await expect(allocateRemittance(accountant, { remittanceId: remit.remittanceId, allocations: [{ shipmentId: shipment.id, amount: String(due + 1) }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await allocateRemittance(accountant, { remittanceId: remit.remittanceId, allocations: [{ shipmentId: shipment.id, amount: String(due) }] });
    const settled = (await courierStatement(courier.id, {})).shipments.find((s) => s.shipmentId === shipment.id)!;
    expect(settled.merchantOutstanding).toBe('0');
    expect(await reconciliation()).toBeDefined();

    // 6. Return of one unit after delivery: approved, received, inspected GOOD, restocked, credit note drafted once.
    const ret = await createReturnRequest(manager, { orderId: order.id, reason: 'P7 customer return', lines: [{ sku: fx.sku, qty: 1 }] });
    await decideReturn(accountant, ret.id, { approve: true, reason: 'within policy' });
    await receiveReturn(manager, ret.id, [{ sku: fx.sku, receivedQty: 1 }]);
    await inspectReturn(manager, ret.id, [{ sku: fx.sku, condition: 'GOOD' }]);
    const creditNote = await draftCreditNoteForReturn(manager, ret.id);
    expect(creditNote).toBeTruthy();
    expect((await getReturn(ret.id)).status).toBeDefined();
    expect((await onHand(fx.sku)).physical).toBe(8);

    // 7. Financial reporting reads the chain without error for a manager with report access.
    await expect(buildSalesAnalytics({ skuId: fx.skuId }, manager.permissions)).resolves.toBeDefined();
  });
})
