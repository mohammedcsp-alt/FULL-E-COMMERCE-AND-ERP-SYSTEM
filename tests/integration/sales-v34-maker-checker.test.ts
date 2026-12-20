import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import type { CurrentUser } from '@/lib/session';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { createAdjustment, createAgreement, createCourier, courierStatement, recordFeePayment, reverseAdjustment, applyFinancialAdjustmentRequestInTx } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { decideApproval } from '@/modules/sales/approvals';
import { createCreditNoteDraft, submitCreditNote } from '@/modules/sales/credit-notes';
import { recordPayment, requestPaymentReversal } from '@/modules/sales/payments';
import { createQuotation } from '@/modules/sales/quotations';
import { assertDiscountAllowed, requestDiscountOverride } from '@/modules/sales/discounts';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

/** A handed-over order with an ISSUED invoice, its courier shipment, and the two staff users used below. */
async function invoicedOrder(mode: 'NET_DEDUCTION' | 'GROSS_REMITTANCE' = 'NET_DEDUCTION') {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('MC COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: mode, effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'maker-checker fixture' });
  const item = await makeSku({ nameEn: uniq('MC ITEM '), physical: 20, prices: { LEVEL_A: 15000 } });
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
  const invoice = await db.salesInvoice.findFirstOrThrow({ where: { orderId: order.id, status: 'ISSUED' } });
  const shipment = await db.courierShipment.findFirstOrThrow({ where: { orderId: order.id } });
  const accountant = await actorFor(STAFF.accountant);
  return { orderId: order.id, invoice, manager, accountant, courierId: courier.id, shipmentId: shipment.id };
}

async function quotationFor(maker: CurrentUser) {
  const sku = await makeSku({ nameEn: uniq('MC QT '), physical: 20, prices: { LEVEL_A: 15000 } });
  const c = await createActiveCustomer('LEVEL_A');
  return createQuotation(maker, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1 }] });
}

describe('V3.4 maker–checker (D-SAL-10, audit F1)', () => {
  it('the maker can never decide: payment reversal, credit note, financial adjustment, courier fee payment, discount override', async () => {
    const { orderId, invoice, manager, accountant, courierId, shipmentId } = await invoicedOrder('GROSS_REMITTANCE');
    const total = invoice.grandTotal.toFixed(0);

    const p = await recordPayment(manager, { orderId, method: 'CASH', amount: total, allocations: [{ invoiceId: invoice.id, amount: total }] });
    const reversal = await requestPaymentReversal(manager, p.id, 'entered against wrong order');
    await expect(decideApproval(manager, { requestId: reversal.reversalRequestId!, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const sku = (invoice.lines as unknown as Array<{ sku: string }>)[0].sku;
    const note = await createCreditNoteDraft(manager, { invoiceId: invoice.id, reason: 'damaged unit', lines: [{ sku, qty: 1, amount: '1000' }] });
    const submitted = await submitCreditNote(manager, note.id);
    await expect(decideApproval(manager, { requestId: submitted.approvalRequestId!, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const adj = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: '-1000', reason: 'goodwill credit', idempotencyKey: `mc-maker-${randomUUID()}` });
    await expect(decideApproval(manager, { requestId: adj.approvalId, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const fee = await recordFeePayment(accountant, { courierId, amount: '1000', paidAt: new Date(), reference: `MC-FEE-${randomUUID().slice(0, 8)}`, idempotencyKey: `mc-fee-${randomUUID()}` });
    await expect(decideApproval(accountant, { requestId: fee.approvalId, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const q = await quotationFor(manager);
    const disc = await requestDiscountOverride(manager, { quotationId: q.id, percent: 15, reason: 'loyal customer' });
    await expect(decideApproval(manager, { requestId: disc.approvalId, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await db.approvalRequest.findUniqueOrThrow({ where: { id: disc.approvalId } })).status).toBe('PENDING');
  });

  it('an actor without approval.decide is refused and nothing changes', async () => {
    const { orderId, invoice, manager } = await invoicedOrder();
    const total = invoice.grandTotal.toFixed(0);
    const p = await recordPayment(manager, { orderId, method: 'CASH', amount: total, allocations: [{ invoiceId: invoice.id, amount: total }] });
    const reversal = await requestPaymentReversal(manager, p.id, 'entered against wrong order');
    const picker = await actorFor(STAFF.picker);
    await expect(decideApproval(picker, { requestId: reversal.reversalRequestId!, approve: true, reason: 'not allowed' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await db.approvalRequest.findUniqueOrThrow({ where: { id: reversal.reversalRequestId! } })).status).toBe('PENDING');
    expect((await db.customerPayment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('REVERSAL_PENDING');
    await expect(createAdjustment(picker, { shipmentId: (await db.courierShipment.findFirstOrThrow({ where: { orderId } })).id, type: 'DISCOUNT', signedAmount: '-1000', reason: 'no rights', idempotencyKey: `mc-picker-${randomUUID()}` })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a second person decides exactly once; a second decision is refused and records nothing extra', async () => {
    const { manager, accountant, courierId } = await invoicedOrder('GROSS_REMITTANCE');
    const key = `mc-once-${randomUUID()}`;
    const pending = await recordFeePayment(accountant, { courierId, amount: '1000', paidAt: new Date(), reference: `MC-ONCE-${randomUUID().slice(0, 8)}`, idempotencyKey: key });
    expect(pending.status).toBe('PENDING_APPROVAL');
    expect(await db.courierFeePayment.count({ where: { idempotencyKey: key } })).toBe(0);
    const first = await decideApproval(manager, { requestId: pending.approvalId, approve: true, reason: 'checked against bank' });
    expect(first.status).toBe('APPROVED');
    expect(await db.courierFeePayment.count({ where: { idempotencyKey: key } })).toBe(1);
    await expect(decideApproval(manager, { requestId: pending.approvalId, approve: true, reason: 'again' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(decideApproval(accountant, { requestId: pending.approvalId, approve: false, reason: 'changed mind' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.courierFeePayment.count({ where: { idempotencyKey: key } })).toBe(1);
    const row = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.approvalId } });
    expect(row.checkerId).toBe(manager.id);
    expect(row.makerId).toBe(accountant.id);
  });

  it('approving a financial adjustment creates the row with proposer and approver as two different people (F1)', async () => {
    const { manager, accountant, shipmentId } = await invoicedOrder();
    const pending = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: '-500', reason: 'goodwill credit', idempotencyKey: `mc-f1-${randomUUID()}` });
    const approved = await decideApproval(accountant, { requestId: pending.approvalId, approve: true, reason: 'agreed' });
    const row = await db.financialAdjustment.findUniqueOrThrow({ where: { id: approved.resultRef! } });
    expect(row.requestedById).toBe(manager.id);
    expect(row.approvedById).toBe(accountant.id);
    expect(row.requestedById).not.toBe(row.approvedById);
  });

  it('F1: the adjustment effect refuses when the proposer is the approver, even when called directly, and so does reversal', async () => {
    const { manager, accountant, shipmentId } = await invoicedOrder();
    const keyF1 = `mc-f1b-${randomUUID()}`;
    const pending = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: '-500', reason: 'goodwill credit', idempotencyKey: keyF1 });
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.approvalId } });
    await expect(db.$transaction((tx) => applyFinancialAdjustmentRequestInTx(tx, req, manager))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await db.financialAdjustment.count({ where: { idempotencyKey: keyF1 } })).toBe(0);
    await decideApproval(accountant, { requestId: pending.approvalId, approve: true, reason: 'agreed' });
    const adjRow = await db.financialAdjustment.findFirstOrThrow({ where: { shipmentId, reversesId: null, signedAmount: { lt: 0 } }, orderBy: { createdAt: 'desc' } });
    const rev = await reverseAdjustment(manager, { adjustmentId: adjRow.id, reason: 'recorded in error', idempotencyKey: `mc-f1r-${randomUUID()}` });
    await expect(decideApproval(manager, { requestId: rev.approvalId, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const reversed = await decideApproval(accountant, { requestId: rev.approvalId, approve: true, reason: 'confirmed' });
    expect((await db.financialAdjustment.findUniqueOrThrow({ where: { id: reversed.resultRef! } })).approvedById).toBe(accountant.id);
  });

  it('atomic: when the effect fails, the request stays PENDING and no financial row is written', async () => {
    const { manager, accountant, courierId, shipmentId } = await invoicedOrder();
    const base = (await courierStatement(courierId, {})).shipments[0].codExpected;
    const amount = String(Math.floor(Number(base) * 0.6));
    const keyA = `mc-atomic-a-${randomUUID()}`;
    const keyB = `mc-atomic-b-${randomUUID()}`;
    // Both requests pass the check at request time; together they would make expected COD negative.
    const a = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: `-${amount}`, reason: 'first', idempotencyKey: keyA });
    const b = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: `-${amount}`, reason: 'second', idempotencyKey: keyB });
    await decideApproval(accountant, { requestId: a.approvalId, approve: true, reason: 'first approved' });
    await expect(decideApproval(accountant, { requestId: b.approvalId, approve: true, reason: 'second' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await db.approvalRequest.findUniqueOrThrow({ where: { id: b.approvalId } })).status).toBe('PENDING');
    expect(await db.financialAdjustment.count({ where: { idempotencyKey: keyB } })).toBe(0);
    expect(await db.financialAdjustment.count({ where: { idempotencyKey: keyA } })).toBe(1);
  });

  it('idempotent request creation: the same key returns the same pending request', async () => {
    const { manager, shipmentId } = await invoicedOrder();
    const key = `mc-idem-${randomUUID()}`;
    const first = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: '-500', reason: 'goodwill credit', idempotencyKey: key });
    const replay = await createAdjustment(manager, { shipmentId, type: 'DISCOUNT', signedAmount: '-500', reason: 'goodwill credit', idempotencyKey: key });
    expect(replay.replayed).toBe(true);
    expect(replay.approvalId).toBe(first.approvalId);
    expect(await db.approvalRequest.count({ where: { idempotencyKey: `fin-adj:${key}` } })).toBe(1);

    const q = await quotationFor(manager);
    const d1 = await requestDiscountOverride(manager, { quotationId: q.id, percent: 12, reason: 'loyal customer' });
    const d2 = await requestDiscountOverride(manager, { quotationId: q.id, percent: 12, reason: 'loyal customer' });
    expect(d2.approvalId).toBe(d1.approvalId);
    expect(d2.replayed).toBe(true);
    expect(await db.approvalRequest.count({ where: { kind: 'DISCOUNT_OVERRIDE', subjectId: q.id } })).toBe(1);
  });

  it('DISCOUNT_OVERRIDE: above 10% needs an approved override; at or below 10% needs none', async () => {
    const manager = await actorFor(STAFF.manager);
    const accountant = await actorFor(STAFF.accountant);
    const q = await quotationFor(manager);
    await expect(requestDiscountOverride(manager, { quotationId: q.id, percent: 10, reason: 'not needed' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await db.$transaction((tx) => assertDiscountAllowed(tx, q.id, 10));
    await expect(db.$transaction((tx) => assertDiscountAllowed(tx, q.id, 15))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const req = await requestDiscountOverride(manager, { quotationId: q.id, percent: 15, reason: 'loyal customer' });
    await expect(db.$transaction((tx) => assertDiscountAllowed(tx, q.id, 15))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const approved = await decideApproval(accountant, { requestId: req.approvalId, approve: true, reason: 'within policy' });
    expect(approved.resultRef).toBe(q.id);
    await db.$transaction((tx) => assertDiscountAllowed(tx, q.id, 15));
    await expect(db.$transaction((tx) => assertDiscountAllowed(tx, q.id, 16))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('INVOICE_VOID is disabled: approval is refused and the invoice is untouched; rejection is allowed', async () => {
    const { invoice, manager, accountant } = await invoicedOrder();
    const req = await db.approvalRequest.create({
      data: { kind: 'INVOICE_VOID', subjectType: 'sales_invoice', subjectId: invoice.id, payload: {}, reason: 'test void request', makerId: manager.id, idempotencyKey: `mc-void-${randomUUID()}` },
    });
    await expect(decideApproval(accountant, { requestId: req.id, approve: true, reason: 'void it' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await db.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('PENDING');
    expect((await db.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } })).status).toBe('ISSUED');
    const rejected = await decideApproval(accountant, { requestId: req.id, approve: false, reason: 'invoices are never cancelled' });
    expect(rejected.status).toBe('REJECTED');
  });
});
