import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { createCreditNoteDraft, submitCreditNote, getCreditNote, listCreditNotes } from '@/modules/sales/credit-notes';
import { decideApproval } from '@/modules/sales/approvals';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

/** A handed-over order with an ISSUED invoice of 2 units of one SKU. Returns the invoice and the SKU's unit price. */
async function issuedInvoice() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('CN COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'cn fixture' });
  const item = await makeSku({ nameEn: uniq('CN ITEM '), physical: 50 });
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
  const line = (invoice.lines as unknown as Array<{ sku: string; unitPrice: string; qty: number; lineTotal: string }>)[0];
  return { invoice, sku: line.sku, unitPrice: Number(line.unitPrice), lineTotal: Number(line.lineTotal), qty: line.qty };
}

const ACCOUNTANT = () => actorFor(STAFF.accountant);
const MANAGER = () => actorFor(STAFF.manager);

describe('V3.4 credit notes and maker–checker (SAL-08, D-SAL-10)', () => {
  it('draft is created with a unique number and leaves the invoice unchanged', async () => {
    const { invoice, sku, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const before = await db.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    const note = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'damaged on arrival', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    expect(note.status).toBe('DRAFT');
    expect(note.creditNoteNumber).toMatch(/^CN-\d{4}-\d{6}$/);
    const after = await db.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(after.grandTotal.toFixed(0)).toBe(before.grandTotal.toFixed(0));
    expect(after.status).toBe('ISSUED');
  });

  it('rejects amounts above the invoiced line and quantities above the invoiced units', async () => {
    const { invoice, sku, lineTotal, qty } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    await expect(createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'too much', lines: [{ sku, qty: 1, amount: String(lineTotal + 1) }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'too many', lines: [{ sku, qty: qty + 1, amount: '1000' }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'unknown', lines: [{ sku: 'NOT-ON-INVOICE', qty: 1, amount: '1000' }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('cumulative credits across drafts are capped by what is still creditable', async () => {
    const { invoice, sku, lineTotal, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const first = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'first return', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    await submitCreditNote(accountant, first.id);
    // only lineTotal - unitPrice remains creditable on this SKU
    await expect(createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'second, too big', lines: [{ sku, qty: 1, amount: String(lineTotal) }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const ok = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'second, fits', lines: [{ sku, qty: 1, amount: String(lineTotal - unitPrice) }] });
    expect(ok.status).toBe('DRAFT');
  });

  it('the maker cannot approve their own credit note, even with approval.decide', async () => {
    const { invoice, sku, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const note = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'maker check', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    const pending = await submitCreditNote(accountant, note.id);
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.approvalRequestId! } });
    // the accountant holds approval.decide (granted by rbac:sync) but is the maker
    await expect(decideApproval(accountant, { requestId: req.id, approve: true, reason: 'self approve' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const still = await db.creditNote.findUniqueOrThrow({ where: { id: note.id } });
    expect(still.status).toBe('PENDING_APPROVAL');
  });

  it('a second person approves: the note posts, the invoice is untouched, and posting happens once', async () => {
    const { invoice, sku, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const manager = await MANAGER();
    const note = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'approved return', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    const pending = await submitCreditNote(accountant, note.id);
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.approvalRequestId! } });
    const result = await decideApproval(manager, { requestId: req.id, approve: true, reason: 'checked against return slip' });
    expect(result.status).toBe('APPROVED');
    const posted = await db.creditNote.findUniqueOrThrow({ where: { id: note.id } });
    expect(posted.status).toBe('POSTED');
    expect(posted.postedAt).not.toBeNull();
    const invAfter = await db.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(invAfter.status).toBe('ISSUED');
    expect(invAfter.grandTotal.toFixed(0)).toBe(invoice.grandTotal.toFixed(0));
    // a decided request cannot be decided again
    await expect(decideApproval(manager, { requestId: req.id, approve: true, reason: 'again' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const audits = await db.auditLog.count({ where: { action: 'approval.approved', entityId: req.id } });
    expect(audits).toBe(1);
  });

  it('rejection returns the note to REJECTED and posts nothing', async () => {
    const { invoice, sku, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const manager = await MANAGER();
    const note = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'to be rejected', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    const pending = await submitCreditNote(accountant, note.id);
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.approvalRequestId! } });
    await decideApproval(manager, { requestId: req.id, approve: false, reason: 'not supported by the return' });
    const rejected = await db.creditNote.findUniqueOrThrow({ where: { id: note.id } });
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.postedAt).toBeNull();
    // a rejected note releases its creditable amount
    const again = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'replacement', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    expect(again.status).toBe('DRAFT');
  });

  it('a non-accountant without approval.decide cannot decide, and a submit cannot be repeated', async () => {
    const { invoice, sku, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const note = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'repeat submit', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    const pending = await submitCreditNote(accountant, note.id);
    await expect(submitCreditNote(accountant, note.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    const reporter = await actorFor(STAFF.reports);
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: pending.approvalRequestId! } });
    await expect(decideApproval(reporter, { requestId: req.id, approve: true, reason: 'no right' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('detail and list expose the note, its approval state and the invoice link', async () => {
    const { invoice, sku, unitPrice } = await issuedInvoice();
    const accountant = await ACCOUNTANT();
    const note = await createCreditNoteDraft(accountant, { invoiceId: invoice.id, reason: 'visible', lines: [{ sku, qty: 1, amount: String(unitPrice) }] });
    const detail = await getCreditNote(note.id);
    expect(detail.invoice.id).toBe(invoice.id);
    expect(detail.approval).toBeNull();
    const list = await listCreditNotes({ q: note.creditNoteNumber, status: '', page: 1, pageSize: 25 });
    expect(list.items.map((i) => i.id)).toContain(note.id);
    await expect(getCreditNote(randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
