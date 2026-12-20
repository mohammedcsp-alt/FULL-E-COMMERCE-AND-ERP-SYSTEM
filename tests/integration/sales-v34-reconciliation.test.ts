import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { allocateRemittance, recordCollection, recordRemittance } from '@/modules/accounting/service';
import { getShippingBalances } from '@/modules/accounting/shipping-balances';
import { createCreditNoteDraft, submitCreditNote } from '@/modules/sales/credit-notes';
import { decideApproval } from '@/modules/sales/approvals';
import { getCustomerStatement } from '@/modules/sales/customer-statement';
import { orderBalance, recordPayment, requestPaymentReversal } from '@/modules/sales/payments';
import { actorFor, STAFF } from '../helpers/fixtures';
import { uniq } from './req-helpers';
import { NET_FEE, handedOverOrder } from './sales-v34-financial-helpers';

/**
 * ISSUE A (customer payments vs courier COD) and ISSUE B (customer statement) reconciliation tests.
 * Rule under test: a customer's money on an order is counted ONCE, whether it arrives as a customer payment or as COD
 * the courier collected. The statement balance is checked against the authoritative figure at every step.
 */
describe('V3.4 customer statement reconciles with the authoritative balance (ISSUE B)', () => {
  it('invoice, partial payment, reversal pending, reversal approved and a posted credit note each keep the ledger reconciled', async () => {
    const f = await handedOverOrder(2);
    const total = Number(f.total);
    const half = String(Math.floor(total / 2));

    const start = await getCustomerStatement(f.manager, f.customerId);
    expect(start.reconciles).toBe(true);
    expect(start.allTimeBalance).toBe(f.total);

    const p = await recordPayment(f.manager, { orderId: f.orderId, method: 'CASH', amount: half, allocations: [{ invoiceId: f.invoice.id, amount: half }] });
    let st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(String(total - Number(half)));
    expect(st.reconciles).toBe(true);
    expect(st.rows.some((r) => r.type === 'PAYMENT' && r.reference === p.paymentNumber && r.credit === half)).toBe(true);
    expect(st.rows.some((r) => r.type === 'PAYMENT_ALLOCATION' && r.invoiceNumber === f.invoice.invoiceNumber && r.applied === half)).toBe(true);

    // a reversal that is only requested still counts (REVERSAL_PENDING)
    const pending = await requestPaymentReversal(f.manager, p.id, 'entered against the wrong order');
    st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(String(total - Number(half)));
    expect(st.reconciles).toBe(true);

    // approved by a second person: the payment stops counting and a debit row appears
    await decideApproval(f.accountant, { requestId: pending.reversalRequestId!, approve: true, reason: 'confirmed reversal' });
    st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(f.total);
    expect(st.reconciles).toBe(true);
    expect(st.rows.some((r) => r.type === 'PAYMENT_REVERSAL' && r.debit === half)).toBe(true);

    // a credit note counts only once POSTED: draft and pending do not move the balance
    const note = await createCreditNoteDraft(f.accountant, { invoiceId: f.invoice.id, reason: 'damaged on arrival', lines: [{ sku: f.sku, qty: 1, amount: f.unitPrice }] });
    st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(f.total);
    const pendingNote = await submitCreditNote(f.accountant, note.id);
    st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(f.total);
    await decideApproval(f.manager, { requestId: pendingNote.approvalRequestId!, approve: true, reason: 'checked against return slip' });
    st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(String(total - Number(f.unitPrice)));
    expect(st.reconciles).toBe(true);
    expect(st.rows.some((r) => r.type === 'CREDIT_NOTE' && r.reference === note.creditNoteNumber && r.credit === f.unitPrice)).toBe(true);
    expect(st.difference).toBe('0');
  });
});

describe('V3.4 customer payments and courier COD cannot both count the same money (ISSUE A)', () => {
  it('a customer payment is refused once the courier has collected COD on the order; the statement shows COD once', async () => {
    const f = await handedOverOrder(2);
    await recordCollection(f.accountant, { shipmentId: f.shipment.id, collectedAmount: f.total, reference: uniq('COD-GUARD-'), idempotencyKey: `cod-guard-${f.shipment.id}` });

    await expect(recordPayment(f.manager, { orderId: f.orderId, method: 'CASH', amount: '1000', allocations: [] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(recordPayment(f.manager, { orderId: f.orderId, method: 'BANK_TRANSFER', amount: '1000', bankReference: 'TRX-GUARD-1', allocations: [] })).rejects.toMatchObject({ code: 'CONFLICT' });

    const st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe('0');
    expect(st.reconciles).toBe(true);
    expect(st.rows.filter((r) => r.type === 'COD_COLLECTION' && r.credit === f.total)).toHaveLength(1);
    const bal = await orderBalance(f.orderId);
    expect(bal?.codCollected).toBe(f.total);
    expect(bal?.open).toBe('0');
  });

  it('COD collection is refused once a customer payment is recorded on the order (the reverse guard)', async () => {
    const f = await handedOverOrder(2);
    await recordPayment(f.manager, { orderId: f.orderId, method: 'CASH', amount: '1000', allocations: [] });

    await expect(
      recordCollection(f.accountant, { shipmentId: f.shipment.id, collectedAmount: f.total, reference: uniq('COD-GUARD-2-'), idempotencyKey: `cod-guard2-${f.shipment.id}` }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const s = await db.courierShipment.findUniqueOrThrow({ where: { id: f.shipment.id } });
    expect(s.codCollected).toBeNull();
    const st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.allTimeBalance).toBe(String(Number(f.total) - 1000));
    expect(st.reconciles).toBe(true);
  });

  it('recording the same COD collection twice with one idempotency key posts it once', async () => {
    const f = await handedOverOrder(2);
    const key = `cod-idem-${f.shipment.id}`;
    const first = await recordCollection(f.accountant, { shipmentId: f.shipment.id, collectedAmount: f.total, reference: 'COD-IDEM', idempotencyKey: key });
    const second = await recordCollection(f.accountant, { shipmentId: f.shipment.id, collectedAmount: f.total, reference: 'COD-IDEM', idempotencyKey: key });
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(await db.courierFinancialEvent.count({ where: { idempotencyKey: key } })).toBe(1);
    const s = await db.courierShipment.findUniqueOrThrow({ where: { id: f.shipment.id } });
    expect(s.codCollected?.toFixed(0)).toBe(f.total);
    // a different key cannot confirm a second value either
    await expect(
      recordCollection(f.accountant, { shipmentId: f.shipment.id, collectedAmount: '1', reference: 'COD-SECOND', idempotencyKey: `cod-second-${f.shipment.id}` }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const st = await getCustomerStatement(f.manager, f.customerId);
    expect(st.rows.filter((r) => r.type === 'COD_COLLECTION')).toHaveLength(1);
    expect(st.reconciles).toBe(true);
  });
});

describe('V3.4 shipping balances (SAL-11) reconcile with shipment rows', () => {
  it('collected COD, courier due and outstanding balance follow the shipment rows; totals equal the row sums', async () => {
    const d = await handedOverOrder(2);
    await recordCollection(d.accountant, { shipmentId: d.shipment.id, collectedAmount: d.total, reference: uniq('SB-COD-'), idempotencyKey: `sb-cod-${d.shipment.id}` });
    const due = String(Number(d.total) - NET_FEE);
    const remit = await recordRemittance(d.accountant, {
      courierId: d.courierId,
      reference: uniq('SB-REMIT-'),
      grossAmount: due,
      receivedAt: new Date(),
      method: 'BANK_TRANSFER',
      idempotencyKey: `sb-remit-${d.shipment.id}`,
    });
    await allocateRemittance(d.accountant, { remittanceId: remit.remittanceId, allocations: [{ shipmentId: d.shipment.id, amount: due }] });

    const sb = await getShippingBalances(d.accountant);
    const row = sb.courierRows.find((r) => r.courierId === d.courierId)!;
    expect(row.shipments).toBe(1);
    expect(row.codCollected).toBe(d.total);
    expect(row.codAwaitingConfirmation).toBe('0');
    expect(row.courierFeesDeductedFromCod).toBe(String(NET_FEE));
    expect(row.courierDue).toBe(due);
    expect(row.transferGross).toBe(due);
    expect(row.transfersAllocatedToShipments).toBe(due);
    expect(row.unallocatedTransfers).toBe('0');
    expect(row.merchantOutstanding).toBe('0');

    // totals are the sums of the courier rows and of the shipment rows in the database
    const rowSum = sb.courierRows.reduce((acc, r) => acc + BigInt(r.codCollected ?? '0'), BigInt(0));
    expect(sb.totals.codCollected).toBe(rowSum.toString());
    const agg = await db.courierShipment.aggregate({ _sum: { codCollected: true } });
    expect(sb.totals.codCollected).toBe((agg._sum.codCollected ?? 0).toString());
    expect(sb.checks.every((c) => c.ok)).toBe(true);
  });

  it('an unallocated transfer shows as unallocated and as outstanding courier balance until allocated', async () => {
    const e = await handedOverOrder(2);
    await recordCollection(e.accountant, { shipmentId: e.shipment.id, collectedAmount: e.total, reference: uniq('SB2-COD-'), idempotencyKey: `sb2-cod-${e.shipment.id}` });
    const due = String(Number(e.total) - NET_FEE);
    await recordRemittance(e.accountant, { courierId: e.courierId, reference: uniq('SB2-REMIT-'), grossAmount: due, receivedAt: new Date(), method: 'CASH', idempotencyKey: `sb2-remit-${e.shipment.id}` });
    const sb = await getShippingBalances(e.accountant);
    const row = sb.courierRows.find((r) => r.courierId === e.courierId)!;
    expect(row.merchantOutstanding).toBe(due);
    expect(row.unallocatedTransfers).toBe(due);
    expect(sb.history.some((h) => h.kind === 'COD_CONFIRMED' && h.orderNumber === e.orderNumber)).toBe(true);
  });
});
