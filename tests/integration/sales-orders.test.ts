import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, secondManager, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import { setTierPrice } from '@/modules/catalog/admin';
import { listCustomerOrders } from '@/modules/commerce/orders';
import { convertQuotation, createQuotation, transitionQuotation } from '@/modules/sales/quotations';
import {
  archiveSalesOrder,
  bulkSalesOrderAction,
  createSalesOrderDraft,
  decideStaffCancellation,
  getSalesOrder,
  issueSalesOrder,
  listSalesOrders,
  loadSalesOrdersForExport,
  requestStaffCancellation,
  restoreSalesOrder,
  updateSalesOrderDraft,
} from '@/modules/sales/sales-orders';
import { renderSalesOrderDocument } from '@/modules/sales/sales-order-document';

/** Sales orders: drafts, issue-once reservation, price and stock guards, trash, maker-checker cancellation, exports. */

const LIST = { view: 'active' as const, dateField: 'created' as const, sort: 'createdAt' as const, dir: 'desc' as const, page: 1, pageSize: 100, deliveryNotice: 'any' as const };

async function reserved(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).reservedQty;
}

describe('Sales orders (03-Sales-Orders)', () => {
  it('a draft reserves nothing, gets an SO number, and stays invisible to the storefront', async () => {
    const sku = await makeSku({ nameEn: uniq('SD '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const before = await reserved(sku.skuId);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 3, note: 'Blue' }] });
    expect(d.orderNumber).toMatch(/^SO-\d{4}-\d{6}$/);
    expect(await reserved(sku.skuId)).toBe(before);
    const order = await getSalesOrder(m, d.id, { availability: true });
    expect(order).toMatchObject({ status: 'DRAFT', source: 'MANUAL', subtotal: '12000', totalCod: '12000' });
    expect(order.items[0]).toMatchObject({ qty: 3, unitPrice: '4000', lineTotal: '12000', note: 'Blue' });
    const storefront = await listCustomerOrders(c.userId, { page: 1, pageSize: 50 });
    expect(storefront.items.map((i) => i.id)).not.toContain(d.id);
  });

  it('issuing reserves stock once, creates the fulfilment job, and a second issue is refused', async () => {
    const sku = await makeSku({ nameEn: uniq('SI '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const before = await reserved(sku.skuId);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'RETAIL', lines: [{ skuId: sku.skuId, qty: 4 }] });
    await issueSalesOrder(m, d.id);
    expect(await reserved(sku.skuId)).toBe(before + 4);
    const issued = await getSalesOrder(m, d.id);
    expect(issued).toMatchObject({ status: 'SUBMITTED', fulfillment: expect.objectContaining({ status: 'PENDING_ASSIGNMENT' }) });
    expect(issued.issuedAt).toBeTruthy();
    await expect(issueSalesOrder(m, d.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await reserved(sku.skuId)).toBe(before + 4);
    await expect(updateSalesOrderDraft(m, d.id, { customerId: c.userId, salesChannel: 'RETAIL', lines: [{ skuId: sku.skuId, qty: 1 }] })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses to issue when stock is short, and leaves the draft untouched', async () => {
    const sku = await makeSku({ nameEn: uniq('SS '), physical: 2, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const before = await reserved(sku.skuId);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 5 }] });
    await expect(issueSalesOrder(m, d.id)).rejects.toMatchObject({ code: 'STOCK_CHANGED' });
    expect(await reserved(sku.skuId)).toBe(before);
    expect((await getSalesOrder(m, d.id)).status).toBe('DRAFT');
  });

  it('refuses to issue when the customer tier price changed after the draft was saved', async () => {
    const sku = await makeSku({ nameEn: uniq('SP '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 1 }] });
    const level = await db.priceLevel.findUniqueOrThrow({ where: { code: 'LEVEL_A' } });
    await setTierPrice(m.id, { skuId: sku.skuId, priceLevelId: level.id, amount: '4500', reason: 'price drift test' });
    await expect(issueSalesOrder(m, d.id)).rejects.toMatchObject({ code: 'PRICE_CHANGED' });
    expect((await getSalesOrder(m, d.id)).status).toBe('DRAFT');
  });

  it('rejects duplicate product lines and out-of-range quantities', async () => {
    const sku = await makeSku({ nameEn: uniq('SV '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    await expect(createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 1 }, { skuId: sku.skuId, qty: 2 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 0 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('only drafts go to the trash; issued orders cannot be trashed; restore returns the draft', async () => {
    const sku = await makeSku({ nameEn: uniq('ST '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const draft = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 1 }] });
    const issued = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 1 }] });
    await issueSalesOrder(m, issued.id);
    await expect(archiveSalesOrder(m, issued.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await archiveSalesOrder(m, draft.id);
    const trash = await listSalesOrders(m, { ...LIST, view: 'archived', q: draft.orderNumber });
    expect(trash.items.map((i) => i.id)).toEqual([draft.id]);
    await restoreSalesOrder(m, draft.id);
    const active = await listSalesOrders(m, { ...LIST, q: draft.orderNumber });
    expect(active.items.map((i) => i.id)).toEqual([draft.id]);
    const bulk = await bulkSalesOrderAction(m, { action: 'archive', ids: [draft.id, issued.id] });
    expect(bulk.done).toEqual([draft.id]);
    expect(bulk.skipped[0]).toMatchObject({ id: issued.id });
  });

  it('cancellation is maker-checker: the requester cannot decide, a second manager approves and reservations are released once', async () => {
    const sku = await makeSku({ nameEn: uniq('SC '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const checker = await secondManager();
    const base = await reserved(sku.skuId);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 2 }] });
    await issueSalesOrder(m, d.id);
    expect(await reserved(sku.skuId)).toBe(base + 2);
    await requestStaffCancellation(m, d.id, 'Customer withdrew the order');
    await expect(decideStaffCancellation(m, d.id, true, 'self approval')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await decideStaffCancellation(checker, d.id, true, 'approved');
    expect((await getSalesOrder(m, d.id)).status).toBe('CANCELLED');
    expect(await reserved(sku.skuId)).toBe(base);
  });

  it('a quotation converted to a sales order gets the SO number and cannot be converted twice', async () => {
    const sku = await makeSku({ nameEn: uniq('SQ '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const q = await createQuotation(m, { customerId: c.userId, items: [{ skuId: sku.skuId, qty: 1 }] });
    await transitionQuotation(m, q.id, 'send', {});
    await transitionQuotation(m, q.id, 'accept', {});
    const order = await convertQuotation(m, q.id, { addressId: c.addressId });
    const row = await getSalesOrder(m, order.id);
    expect(row.orderNumber).toMatch(/^SO-/);
    expect(row.quotation?.quotationNumber).toBe(q.quotationNumber);
    await expect(convertQuotation(m, q.id, { addressId: c.addressId })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('exports are permission-checked and audited; the customer document hides stock and internal notes', async () => {
    const sku = await makeSku({ nameEn: uniq('SE '), physical: 10, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'RETAIL', generalNote: 'Deliver after 5pm', lines: [{ skuId: sku.skuId, qty: 2, note: 'Fragile' }] });
    await expect(loadSalesOrdersForExport(c.actor, [d.id], 'pdf')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const docs = await loadSalesOrdersForExport(m, [d.id], 'pdf');
    expect(await db.auditLog.count({ where: { entityType: 'order', entityId: d.id, action: 'sales_order.export' } })).toBe(1);
    const html = renderSalesOrderDocument(docs, 'en');
    expect(html).toContain(d.orderNumber);
    expect(html).toContain('Deliver after 5pm');
    expect(html).toContain('Fragile');
    expect(html).not.toMatch(/Available|المتوفر/);
  });
});
