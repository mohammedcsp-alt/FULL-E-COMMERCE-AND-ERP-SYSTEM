import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import {
  addQuotationNote,
  archiveQuotation,
  bulkQuotationAction,
  convertQuotation,
  createQuotation,
  getQuotation,
  loadQuotationsForExport,
  transitionQuotation,
} from '@/modules/sales/quotations';
import { renderQuotationDocument } from '@/modules/sales/quotation-document';
import { quotationsWorkbook } from '@/modules/sales/quotation-export';
import { htmlToPdf } from '@/lib/pdf';
import { setTierPrice } from '@/modules/catalog/admin';

/** Quotations operations: bulk actions, expiry, conversion rules, historical prices, availability gating and exports. */
describe('Quotations operations (bulk, expiry, conversion, exports)', () => {
  async function draft(customerUserId: string, skuId: string, m: Awaited<ReturnType<typeof actorFor>>) {
    return createQuotation(m, { customerId: customerUserId, items: [{ skuId, qty: 1 }] });
  }

  it('bulk cancel needs a reason; bulk trash only takes drafts; bulk restore only takes trashed quotations', async () => {
    const sku = await makeSku({ nameEn: uniq('BK '), physical: 5, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const d1 = await draft(c.userId, sku.skuId, m);
    const d2 = await draft(c.userId, sku.skuId, m);
    const sent = await draft(c.userId, sku.skuId, m);
    await transitionQuotation(m, sent.id, 'send', {});

    await expect(bulkQuotationAction(m, { action: 'cancel', ids: [d1.id], reason: '' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const trash = await bulkQuotationAction(m, { action: 'archive', ids: [d1.id, d2.id, sent.id] });
    expect(trash.done.sort()).toEqual([d1.id, d2.id].sort());
    expect(trash.skipped).toEqual([expect.objectContaining({ id: sent.id })]);

    const restore = await bulkQuotationAction(m, { action: 'restore', ids: [d1.id, sent.id] });
    expect(restore.done).toEqual([d1.id]);
    expect(restore.skipped[0].id).toBe(sent.id);

    const cancel = await bulkQuotationAction(m, { action: 'cancel', ids: [sent.id, d2.id], reason: 'Customer no longer interested' });
    expect(cancel.done.sort()).toEqual([sent.id, d2.id].sort());
    expect((await getQuotation(sent.id)).status).toBe('CANCELLED');
  });

  it('an expired SENT quotation is marked EXPIRED and cannot be accepted or converted', async () => {
    const sku = await makeSku({ nameEn: uniq('EX '), physical: 5, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await draft(c.userId, sku.skuId, m);
    await transitionQuotation(m, q.id, 'send', {});
    await db.quotation.update({ where: { id: q.id }, data: { validUntil: new Date(Date.now() - 60_000) } });

    expect((await getQuotation(q.id)).status).toBe('EXPIRED');
    await expect(transitionQuotation(m, q.id, 'accept', {})).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('converts an accepted quotation once, refuses a duplicate conversion, and keeps the quoted price after a tier change', async () => {
    const sku = await makeSku({ nameEn: uniq('CV '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await draft(c.userId, sku.skuId, m);
    await transitionQuotation(m, q.id, 'send', {});
    await transitionQuotation(m, q.id, 'accept', {});

    const level = await db.priceLevel.findUniqueOrThrow({ where: { code: 'LEVEL_A' } });
    await setTierPrice(m.id, { skuId: sku.skuId, priceLevelId: level.id, amount: '4500', reason: 'tier change test' });
    expect((await getQuotation(q.id)).items[0].listUnitPrice).toBe('4000');

    await expect(convertQuotation(m, q.id, { addressId: c.addressId })).rejects.toMatchObject({ code: 'PRICE_CHANGED' });

    await setTierPrice(m.id, { skuId: sku.skuId, priceLevelId: level.id, amount: '4000', reason: 'restore for conversion' });
    const order = await convertQuotation(m, q.id, { addressId: c.addressId });
    expect(order).toBeTruthy();
    await expect(convertQuotation(m, q.id, { addressId: c.addressId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await getQuotation(q.id)).status).toBe('CONVERTED');
  });

  it('hides stock availability unless the viewer asks for it', async () => {
    const sku = await makeSku({ nameEn: uniq('AV '), physical: 7, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await draft(c.userId, sku.skuId, m);
    expect((await getQuotation(q.id)).items[0].available).toBeNull();
    expect((await getQuotation(q.id, { availability: true })).items[0].available).toBe(7);
  });

  it('refuses exports to customers and records an audit entry for each exported quotation', async () => {
    const sku = await makeSku({ nameEn: uniq('EXP '), physical: 3, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await draft(c.userId, sku.skuId, m);
    await expect(loadQuotationsForExport(c.actor, [q.id], 'pdf')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await loadQuotationsForExport(m, [q.id], 'pdf');
    const audit = await db.auditLog.count({ where: { entityType: 'quotation', entityId: q.id, action: 'quotation.export' } });
    expect(audit).toBe(1);
  });

  it('customer document shows the approved price and validity but never stock or internal notes', async () => {
    const sku = await makeSku({ nameEn: uniq('DOC '), physical: 9, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 2, discountPct: 5, note: 'Delivery Tuesday' }], notes: 'Please confirm by Friday' });
    await addQuotationNote(m, q.id, 'INTERNAL ONLY DO NOT SHOW');
    const full = await getQuotation(q.id, { availability: true });
    const html = renderQuotationDocument([full], 'en');
    expect(html).toContain(full.quotationNumber);
    expect(html).toContain('3,800');
    expect(html).toContain('Delivery Tuesday');
    expect(html).not.toContain('INTERNAL ONLY DO NOT SHOW');
    expect(html).not.toMatch(/Available|المتوفر/);
    const ar = renderQuotationDocument([full], 'ar');
    expect(ar).toContain('dir="rtl"');
  });

  it('produces a real PDF and a non-empty Excel workbook', async () => {
    const sku = await makeSku({ nameEn: uniq('FILE '), physical: 3, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await draft(c.userId, sku.skuId, m);
    const docs = await loadQuotationsForExport(m, [q.id], 'pdf');
    const pdf = await htmlToPdf(renderQuotationDocument(docs, 'ar'));
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    const xlsx = await quotationsWorkbook(docs, 'en');
    expect(xlsx.subarray(0, 2).toString('latin1')).toBe('PK');
  }, 90_000);
});
