import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import {
  createQuotation,
  updateDraftQuotation,
  transitionQuotation,
  duplicateQuotation,
  convertQuotation,
  getQuotation,
  listQuotations,
} from '@/modules/sales/quotations';

const DAY = 24 * 3600 * 1000;

async function customerWithAddress(level: 'LEVEL_A' | 'LEVEL_B' = 'LEVEL_A') {
  const c = await createActiveCustomer(level);
  return { customer: { id: c.userId }, addressId: c.addressId };
}

async function reservedOf(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).reservedQty;
}

async function setTier(skuId: string, amount: number) {
  const level = await db.priceLevel.findUniqueOrThrow({ where: { code: 'LEVEL_A' } });
  await db.tierPrice.updateMany({ where: { skuId, priceLevelId: level.id }, data: { amount: new Prisma.Decimal(amount) } });
}

describe('V3.4 quotations (SAL-03, D-SAL-02)', () => {
  it('a draft prices from the tier, reserves nothing, and creates no order', async () => {
    const sku = await makeSku({ nameEn: uniq('QT ITEM '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const reservedBefore = await reservedOf(sku.skuId);
    const ordersBefore = await db.order.count({ where: { customerId: customer.id } });
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 3 }] });
    expect(q.status).toBe('DRAFT');
    expect(q.quotationNumber).toMatch(/^QT-\d{4}-\d{6}$/);
    expect(q.subtotal.toFixed(0)).toBe('45000');
    expect(q.validityDays).toBe(7);
    expect(q.validUntil).toBeNull();
    expect(await reservedOf(sku.skuId)).toBe(reservedBefore);
    expect(await db.order.count({ where: { customerId: customer.id } })).toBe(ordersBefore);
  });

  it('sending freezes validity (7 days) and later tier changes never alter the quoted price', async () => {
    const sku = await makeSku({ nameEn: uniq('QT SNAP '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 2 }] });
    const sent = await transitionQuotation(manager, q.id, 'send', {});
    expect(sent.status).toBe('SENT');
    const span = sent.validUntil!.getTime() - sent.sentAt!.getTime();
    expect(Math.round(span / DAY)).toBe(7);
    await setTier(sku.skuId, 99999);
    const detail = await getQuotation(q.id);
    expect(detail.items[0].unitPrice).toBe('15000');
    await setTier(sku.skuId, 15000);
  });

  it('an expired quotation cannot be accepted, and expiry is applied on read', async () => {
    const sku = await makeSku({ nameEn: uniq('QT EXP '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] });
    await transitionQuotation(manager, q.id, 'send', {});
    await db.quotation.update({ where: { id: q.id }, data: { validUntil: new Date(Date.now() - DAY) } });
    const detail = await getQuotation(q.id);
    expect(detail.status).toBe('EXPIRED');
    await expect(transitionQuotation(manager, q.id, 'accept', {})).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('transitions follow the state machine and rejection/cancellation need a reason', async () => {
    const sku = await makeSku({ nameEn: uniq('QT FSM '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] });
    await expect(transitionQuotation(manager, q.id, 'accept', {})).rejects.toMatchObject({ code: 'CONFLICT' });
    await transitionQuotation(manager, q.id, 'send', {});
    await expect(transitionQuotation(manager, q.id, 'reject', {})).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const rejected = await transitionQuotation(manager, q.id, 'reject', { reason: 'customer chose another supplier' });
    expect(rejected.status).toBe('REJECTED');
    await expect(transitionQuotation(manager, q.id, 'send', {})).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a sent quotation is not editable; a draft is, and edits re-price from the current tier', async () => {
    const sku = await makeSku({ nameEn: uniq('QT EDIT '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] });
    const edited = await updateDraftQuotation(manager, q.id, { items: [{ skuId: sku.skuId, qty: 4 }] });
    expect(edited.subtotal.toFixed(0)).toBe('60000');
    await transitionQuotation(manager, q.id, 'send', {});
    await expect(updateDraftQuotation(manager, q.id, { items: [{ skuId: sku.skuId, qty: 1 }] })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('conversion creates one order, reserves stock, and marks the quotation CONVERTED; a second conversion is refused', async () => {
    const sku = await makeSku({ nameEn: uniq('QT CONV '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer, addressId } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 2 }] });
    await transitionQuotation(manager, q.id, 'send', {});
    await transitionQuotation(manager, q.id, 'accept', {});
    const reservedBefore = await reservedOf(sku.skuId);
    const order = await convertQuotation(manager, q.id, { addressId });
    expect(order.orderNumber).toBeTruthy();
    expect(await reservedOf(sku.skuId)).toBe(reservedBefore + 2);
    const after = await getQuotation(q.id);
    expect(after.status).toBe('CONVERTED');
    expect(after.convertedOrder?.id).toBe(order.id);
    await expect(convertQuotation(manager, q.id, { addressId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.order.count({ where: { quotation: { id: q.id } } })).toBe(1);
  });

  it('conversion refuses when a price changed after acceptance: no order, no reservation, quotation stays ACCEPTED', async () => {
    const sku = await makeSku({ nameEn: uniq('QT PRICE '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer, addressId } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] });
    await transitionQuotation(manager, q.id, 'send', {});
    await transitionQuotation(manager, q.id, 'accept', {});
    await setTier(sku.skuId, 17000);
    const reservedBefore = await reservedOf(sku.skuId);
    await expect(convertQuotation(manager, q.id, { addressId })).rejects.toMatchObject({ code: 'PRICE_CHANGED' });
    expect(await reservedOf(sku.skuId)).toBe(reservedBefore);
    expect((await getQuotation(q.id)).status).toBe('ACCEPTED');
    await setTier(sku.skuId, 15000);
  });

  it('conversion refuses on insufficient stock atomically and leaves the quotation convertible later', async () => {
    const sku = await makeSku({ nameEn: uniq('QT STOCK '), physical: 2, prices: { LEVEL_A: 15000 } });
    const { customer, addressId } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 2 }] });
    await transitionQuotation(manager, q.id, 'send', {});
    await transitionQuotation(manager, q.id, 'accept', {});
    // another customer takes the stock first
    await db.inventoryBalance.update({ where: { skuId: sku.skuId }, data: { physicalOnHand: 0 } });
    await expect(convertQuotation(manager, q.id, { addressId })).rejects.toMatchObject({ code: 'STOCK_CHANGED' });
    expect((await getQuotation(q.id)).status).toBe('ACCEPTED');
    expect(await db.order.count({ where: { quotation: { id: q.id } } })).toBe(0);
    await db.inventoryBalance.update({ where: { skuId: sku.skuId }, data: { physicalOnHand: 5 } });
    await expect(convertQuotation(manager, q.id, { addressId })).resolves.toBeTruthy();
  });

  it('duplicating keeps the original unchanged and re-prices the copy at the current tier', async () => {
    const sku = await makeSku({ nameEn: uniq('QT DUP '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] });
    await transitionQuotation(manager, q.id, 'send', {});
    await setTier(sku.skuId, 16000);
    const copy = await duplicateQuotation(manager, q.id);
    expect(copy.status).toBe('DRAFT');
    expect(copy.duplicatedFromId).toBe(q.id);
    expect(copy.subtotal.toFixed(0)).toBe('16000');
    expect((await getQuotation(q.id)).items[0].unitPrice).toBe('15000');
    await setTier(sku.skuId, 15000);
  });

  it('an accountant without quotation permissions cannot create, and listing shows the quotation', async () => {
    const sku = await makeSku({ nameEn: uniq('QT PERM '), physical: 20, prices: { LEVEL_A: 15000 } });
    const { customer } = await customerWithAddress();
    const accountant = await actorFor(STAFF.accountant);
    await expect(createQuotation(accountant, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const manager = await actorFor(STAFF.manager);
    const q = await createQuotation(manager, { customerId: customer.id, items: [{ skuId: sku.skuId, qty: 1 }] });
    const list = await listQuotations({ q: q.quotationNumber, status: '', customerId: '', view: 'active', dateField: 'issue', from: '', to: '', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25 });
    expect(list.items.map((i) => i.id)).toContain(q.id);
    await expect(getQuotation(randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
