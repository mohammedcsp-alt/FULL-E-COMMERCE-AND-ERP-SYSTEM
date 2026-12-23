import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, secondManager, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import { decideApproval } from '@/modules/sales/approvals';
import { requestDiscountOverride } from '@/modules/sales/discounts';
import {
  addQuotationNote,
  archiveQuotation,
  createQuotation,
  getQuotation,
  listQuotations,
  restoreQuotation,
  transitionQuotation,
  updateDraftQuotation,
} from '@/modules/sales/quotations';

/** Quotations module update: line discounts, trash, notes, issue date, public id, filters and availability. */
describe('Quotations module update (02-Quotations)', () => {
  it('applies a line discount, rounds whole dinars, and refuses a discount above 10% without an approved override', async () => {
    const sku = await makeSku({ nameEn: uniq('QD '), physical: 20, prices: { LEVEL_A: 15001 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);

    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 2, discountPct: 5 }] });
    const saved = await getQuotation(q.id);
    expect(saved.items[0]).toMatchObject({ listUnitPrice: '15001', discountPct: 5, unitPrice: '14251', lineTotal: '28502' });
    expect(saved.subtotal).toBe('28502');

    await expect(createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1, discountPct: 15 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(updateDraftQuotation(m, q.id, { items: [{ skuId: sku.skuId, qty: 1, discountPct: 15 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const checker = await secondManager();
    const req = await requestDiscountOverride(m, { quotationId: q.id, percent: 15, reason: 'Loyal customer' });
    await decideApproval(checker, { requestId: req.approvalId, approve: true, reason: 'approved for test' });
    await updateDraftQuotation(m, q.id, { items: [{ skuId: sku.skuId, qty: 1, discountPct: 15 }] });
    const after = await getQuotation(q.id);
    expect(after.items[0]).toMatchObject({ discountPct: 15, unitPrice: '12751', lineTotal: '12751' });
  });

  it('moves a draft to the trash and restores it; a sent quotation cannot be trashed', async () => {
    const sku = await makeSku({ nameEn: uniq('QA '), physical: 5, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1 }] });

    await archiveQuotation(m, q.id);
    const active = await listQuotations({ q: q.quotationNumber, status: '', customerId: '', view: 'active', dateField: 'issue', from: '', to: '', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25 });
    const trash = await listQuotations({ q: q.quotationNumber, status: '', customerId: '', view: 'archived', dateField: 'issue', from: '', to: '', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25 });
    expect(active.items.map((i) => i.id)).not.toContain(q.id);
    expect(trash.items.map((i) => i.id)).toContain(q.id);

    await restoreQuotation(m, q.id);
    const back = await listQuotations({ q: q.quotationNumber, status: '', customerId: '', view: 'active', dateField: 'issue', from: '', to: '', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25 });
    expect(back.items.map((i) => i.id)).toContain(q.id);

    await transitionQuotation(m, q.id, 'send', {});
    await expect(archiveQuotation(m, q.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('records internal notes on the timeline and keeps the general note separate', async () => {
    const sku = await makeSku({ nameEn: uniq('QN '), physical: 5, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1 }], notes: 'General note' });
    await addQuotationNote(m, q.id, 'Called the customer');
    const view = await getQuotation(q.id);
    expect(view.notes).toBe('General note');
    expect(view.internalNotes.map((n) => n.body)).toEqual(['Called the customer']);
    expect(view.timeline.map((t) => t.action)).toContain('quotation.create');
    await expect(addQuotationNote(m, q.id, '   ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('stores issue date and a public identifier; default validity is 7 days from sending', async () => {
    const sku = await makeSku({ nameEn: uniq('QI '), physical: 5, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1 }], issueDate: '2026-12-20T00:00:00+03:00' });
    const draft = await getQuotation(q.id);
    expect(new Date(draft.issueDate).toISOString()).toBe('2026-12-19T21:00:00.000Z');
    expect(draft.publicId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(draft.validityDays).toBe(7);
    await transitionQuotation(m, q.id, 'send', {});
    const sent = await getQuotation(q.id);
    const days = (sent.validUntil!.getTime() - (sent.sentAt!.getTime())) / (24 * 3600 * 1000);
    expect(Math.round(days)).toBe(7);
  });

  it('filters by status and customer, sorts, and shows availability (on hand minus reserved)', async () => {
    const sku = await makeSku({ nameEn: uniq('QF '), physical: 9, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1 }] });
    const byCustomer = await listQuotations({ q: '', status: 'DRAFT', customerId: c.userId, view: 'active', dateField: 'issue', from: '', to: '', sort: 'number', dir: 'asc', page: 1, pageSize: 25 });
    expect(byCustomer.items.map((i) => i.id)).toContain(q.id);
    expect(byCustomer.items.every((i) => i.status === 'DRAFT' && i.customerId === c.userId)).toBe(true);
    const sentOnly = await listQuotations({ q: '', status: 'SENT', customerId: c.userId, view: 'active', dateField: 'issue', from: '', to: '', sort: 'number', dir: 'asc', page: 1, pageSize: 25 });
    expect(sentOnly.items.length).toBe(0);
    const view = await getQuotation(q.id, { availability: true });
    expect(view.items[0].available).toBe(9);
    await expect(getQuotation(randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const bal = await db.inventoryBalance.findUniqueOrThrow({ where: { skuId: sku.skuId } });
    expect(bal.reservedQty).toBe(0);
  });
});
