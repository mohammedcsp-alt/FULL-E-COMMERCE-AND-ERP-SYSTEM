import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { decideApproval } from '@/modules/sales/approvals';
import { orderBalance, recordPayment, requestPaymentReversal, getPayment, listPayments } from '@/modules/sales/payments';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

/** A handed-over order with an ISSUED invoice. */
async function invoicedOrder() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('PAY COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'pay fixture' });
  const item = await makeSku({ nameEn: uniq('PAY ITEM '), physical: 20 });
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
  return { orderId: order.id, invoice, manager };
}

describe('V3.4 customer payments (SAL-09, D-SAL-07)', () => {
  it('a cash payment allocated to the invoice reduces the open balance; the remainder stays as credit', async () => {
    const { orderId, invoice, manager } = await invoicedOrder();
    const total = invoice.grandTotal.toFixed(0);
    const half = String(Math.floor(Number(total) / 2));
    const p = await recordPayment(manager, { orderId, method: 'CASH', amount: total, allocations: [{ invoiceId: invoice.id, amount: half }] });
    expect(p.paymentNumber).toMatch(/^PAY-\d{4}-\d{6}$/);
    const bal = await orderBalance(orderId);
    expect(bal?.paid).toBe(half);
    expect(bal?.open).toBe(String(Number(total) - Number(half)));
    const detail = await getPayment(p.id);
    expect(detail.allocations).toHaveLength(1);
  });

  it('refuses an allocation above the open balance, an allocation above the amount received, and a transfer without reference', async () => {
    const { orderId, invoice, manager } = await invoicedOrder();
    const total = invoice.grandTotal.toFixed(0);
    await expect(recordPayment(manager, { orderId, method: 'CASH', amount: String(Number(total) + 10), allocations: [{ invoiceId: invoice.id, amount: String(Number(total) + 1) }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(recordPayment(manager, { orderId, method: 'CASH', amount: '100', allocations: [{ invoiceId: invoice.id, amount: '200' }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(recordPayment(manager, { orderId, method: 'BANK_TRANSFER', amount: '100', allocations: [] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const ok = await recordPayment(manager, { orderId, method: 'BANK_TRANSFER', amount: '100', bankReference: 'TRX-889123', allocations: [] });
    expect(ok.bankReference).toBe('TRX-889123');
    const bal = await orderBalance(orderId);
    expect(bal?.paid).toBe('0');
  });

  it('reversal: the payment keeps counting until a second person approves; approval reverses it and frees the balance', async () => {
    const { orderId, invoice, manager } = await invoicedOrder();
    const total = invoice.grandTotal.toFixed(0);
    const p = await recordPayment(manager, { orderId, method: 'CASH', amount: total, allocations: [{ invoiceId: invoice.id, amount: total }] });
    const pending = await requestPaymentReversal(manager, p.id, 'entered against wrong order');
    expect(pending.status).toBe('REVERSAL_PENDING');
    expect((await orderBalance(orderId))?.open).toBe('0');
    // the maker cannot approve their own reversal
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.reversalRequestId! } });
    await expect(decideApproval(manager, { requestId: req.id, approve: true, reason: 'self approve' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const accountant = await actorFor(STAFF.accountant);
    await decideApproval(accountant, { requestId: req.id, approve: true, reason: 'confirmed reversal' });
    const reversed = await db.customerPayment.findUniqueOrThrow({ where: { id: p.id } });
    expect(reversed.status).toBe('REVERSED');
    expect((await orderBalance(orderId))?.open).toBe(total);
    await expect(requestPaymentReversal(manager, p.id, 'again please')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a rejected reversal returns the payment to RECORDED with its allocation intact', async () => {
    const { orderId, invoice, manager } = await invoicedOrder();
    const total = invoice.grandTotal.toFixed(0);
    const p = await recordPayment(manager, { orderId, method: 'CASH', amount: total, allocations: [{ invoiceId: invoice.id, amount: total }] });
    const pending = await requestPaymentReversal(manager, p.id, 'check the reversal path');
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.reversalRequestId! } });
    const accountant = await actorFor(STAFF.accountant);
    await decideApproval(accountant, { requestId: req.id, approve: false, reason: 'payment is correct' });
    const back = await db.customerPayment.findUniqueOrThrow({ where: { id: p.id } });
    expect(back.status).toBe('RECORDED');
    expect((await orderBalance(orderId))?.open).toBe('0');
    const list = await listPayments({ q: p.paymentNumber, status: '', page: 1, pageSize: 10 });
    expect(list.items.map((i) => i.id)).toContain(p.id);
  });
});
