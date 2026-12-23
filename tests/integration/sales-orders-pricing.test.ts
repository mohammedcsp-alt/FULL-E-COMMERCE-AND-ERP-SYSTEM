import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, createSkuFixture, KIRKUK_ID, secondManager, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import { buildQuote, resolveShippingFee } from '@/modules/commerce/quote';
import { placeOrder } from '@/modules/commerce/checkout';
import { setCartLine } from '@/modules/commerce/cart';
import { listCustomerOrders } from '@/modules/commerce/orders';
import { decideApproval } from '@/modules/sales/approvals';
import { allocateOrderDiscount, applyDiscount, prorateAccepted } from '@/modules/sales/order-pricing';
import {
  createSalesOrderDraft,
  getSalesOrder,
  issueSalesOrder,
  listSalesOrders,
  requestOrderDiscountOverride,
  updateSalesOrderDraft,
} from '@/modules/sales/sales-orders';

/** Sales-order pricing (line and order discounts, approval), shipping resolution, storefront convergence, and pure helpers. */

const LIST = { view: 'active' as const, dateField: 'created' as const, sort: 'createdAt' as const, dir: 'desc' as const, page: 1, pageSize: 200, deliveryNotice: 'any' as const };

async function reserved(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).reservedQty;
}

describe('discount arithmetic (pure)', () => {
  it('percent and amount discounts round half-up to whole IQD and report the effective percentage', () => {
    expect(applyDiscount(new Prisma.Decimal(12000), { kind: 'PERCENT', value: 10 }, 'x')).toMatchObject({ effectivePct: 10 });
    expect(applyDiscount(new Prisma.Decimal(12000), { kind: 'PERCENT', value: 10 }, 'x').amount.toFixed(0)).toBe('1200');
    expect(applyDiscount(new Prisma.Decimal(1000), { kind: 'AMOUNT', value: 250 }, 'x')).toMatchObject({ effectivePct: 25 });
    expect(() => applyDiscount(new Prisma.Decimal(1000), { kind: 'AMOUNT', value: 1001 }, 'x')).toThrow();
  });

  it('order discount allocation sums exactly to the order discount, and accepted quantities prorate', () => {
    const items = [
      { id: 'a', lineTotal: new Prisma.Decimal(10000) },
      { id: 'b', lineTotal: new Prisma.Decimal(5000) },
      { id: 'c', lineTotal: new Prisma.Decimal(3333) },
    ];
    const alloc = allocateOrderDiscount(items, new Prisma.Decimal(1001));
    const sum = [...alloc.values()].reduce((acc, v) => acc.add(v), new Prisma.Decimal(0));
    expect(sum.toFixed(0)).toBe('1001');
    expect(prorateAccepted(new Prisma.Decimal(900), 2, 3).toFixed(0)).toBe('600');
    expect(prorateAccepted(new Prisma.Decimal(900), 3, 3).toFixed(0)).toBe('900');
    expect(prorateAccepted(new Prisma.Decimal(900), 0, 3).toFixed(0)).toBe('0');
  });
});

describe('sales-order pricing and shipping', () => {
  it('applies line and order discounts, recalculates totals, and stores each discount', async () => {
    const s1 = await makeSku({ nameEn: uniq('DL1 '), physical: 20, prices: { LEVEL_A: 4000 } });
    const s2 = await makeSku({ nameEn: uniq('DL2 '), physical: 20, prices: { LEVEL_A: 1000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const d = await createSalesOrderDraft(m, {
      customerId: c.userId,
      salesChannel: 'WHOLESALE',
      lines: [
        { skuId: s1.skuId, qty: 3, discount: { kind: 'PERCENT', value: 10 } },
        { skuId: s2.skuId, qty: 2, discount: { kind: 'AMOUNT', value: 150 } },
      ],
      orderDiscount: null,
    });
    let o = await getSalesOrder(m, d.id);
    expect(o.items.map((i) => i.lineDiscount)).toEqual(['1200', '150']);
    expect(o.subtotal).toBe('12650');
    expect(o.totalCod).toBe('12650');

    await updateSalesOrderDraft(m, d.id, {
      customerId: c.userId,
      salesChannel: 'WHOLESALE',
      lines: [
        { skuId: s1.skuId, qty: 3, discount: { kind: 'PERCENT', value: 10 } },
        { skuId: s2.skuId, qty: 2, discount: { kind: 'AMOUNT', value: 150 } },
      ],
      orderDiscount: { kind: 'PERCENT', value: 5 },
    });
    o = await getSalesOrder(m, d.id);
    expect(o.orderDiscount).toMatchObject({ kind: 'PERCENT', value: '5', amount: '633' });
    expect(o.subtotal).toBe('12017');
    expect(o.totalCod).toBe('12017');
  });

  it('refuses a discount above the limit on create, and issues only after a different manager approves the override', async () => {
    const sku = await makeSku({ nameEn: uniq('DA '), physical: 20, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const checker = await secondManager();
    await expect(
      createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 2, discount: { kind: 'PERCENT', value: 15 } }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 2 }] });
    const input = { customerId: c.userId, salesChannel: 'WHOLESALE', lines: [{ skuId: sku.skuId, qty: 2, discount: { kind: 'PERCENT' as const, value: 15 } }] };
    await expect(updateSalesOrderDraft(m, d.id, input)).rejects.toThrow();

    const req = await requestOrderDiscountOverride(m, d.id, 15, 'Bulk contract');
    const again = await requestOrderDiscountOverride(m, d.id, 15, 'Bulk contract');
    expect(again.approvalId).toBe(req.approvalId);
    expect(again.replayed).toBe(true);

    await expect(decideApproval(m, { requestId: req.approvalId, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await decideApproval(checker, { requestId: req.approvalId, approve: true, reason: 'Approved' });
    await updateSalesOrderDraft(m, d.id, input);
    expect((await getSalesOrder(m, d.id)).items[0].lineDiscount).toBe('1200');
    const issued = await issueSalesOrder(m, d.id);
    expect(issued.status).toBe('SUBMITTED');
  });

  it('a customer with no shipping rule is marked as pending configuration, not zero-cost, and cannot be issued', async () => {
    const sku = await makeSku({ nameEn: uniq('SHP '), physical: 20, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    await db.address.updateMany({ where: { customerId: c.userId }, data: { governorateId: KIRKUK_ID, areaId: null } });
    const m = await actorFor(STAFF.manager);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'RETAIL', shippingRequested: true, lines: [{ skuId: sku.skuId, qty: 1 }] });
    const o = await getSalesOrder(m, d.id);
    expect(o.shippingPending).toBe(true);
    expect(o.shippingFee).toBe('0');
    await expect(issueSalesOrder(m, d.id)).rejects.toMatchObject({ code: 'SHIPPING_RULE_MISSING' });
    expect((await getSalesOrder(m, d.id)).status).toBe('DRAFT');
  });

  it('uses the same delivery-rate service as storefront checkout and stores the fee on the draft', async () => {
    const sku = await makeSku({ nameEn: uniq('SHB '), physical: 20, prices: { LEVEL_A: 4000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const address = await db.address.findFirstOrThrow({ where: { customerId: c.userId } });
    const rate = await db.$transaction((tx) => resolveShippingFee(tx, address.governorateId, address.areaId));
    const m = await actorFor(STAFF.manager);
    const d = await createSalesOrderDraft(m, { customerId: c.userId, salesChannel: 'RETAIL', shippingRequested: true, lines: [{ skuId: sku.skuId, qty: 1 }] });
    const o = await getSalesOrder(m, d.id);
    if (rate === null) {
      expect(o.shippingPending).toBe(true);
    } else {
      expect(o.shippingPending).toBe(false);
      expect(o.shippingFee).toBe(rate.toFixed(0));
      expect(o.totalCod).toBe(String(Number(o.subtotal) + rate.toNumber()));
    }
  });
});

describe('storefront and sales orders share one workflow', () => {
  it('a storefront checkout appears once in the sales list, with one reservation set and one fulfilment job', async () => {
    const fx = await createSkuFixture({ physical: 5 });
    const c = await createActiveCustomer('LEVEL_A');
    await setCartLine({ customerId: c.userId, priceLevelId: c.priceLevelId, sku: fx.sku, qty: 2 });
    const quoteHash = (await db.$transaction((tx) => buildQuote(tx, { customerId: c.userId, addressId: c.addressId }))).quoteHash;
    const before = await reserved(fx.skuId);
    const placed = await placeOrder({ customerId: c.userId, idempotencyKey: `sf-${randomUUID()}`, addressId: c.addressId, quoteHash });
    const orderId = (placed as { id?: string }).id ?? (placed as { orderId?: string }).orderId;
    expect(await reserved(fx.skuId)).toBe(before + 2);

    const order = await db.order.findFirstOrThrow({ where: { customerId: c.userId }, include: { fulfillmentJob: true } });
    expect(order.source).toBe('STOREFRONT');
    expect(order.fulfillmentJob).not.toBeNull();
    expect(orderId ?? order.id).toBe(order.id);
    const reservations = await db.inventoryReservation.count({ where: { orderId: order.id, skuId: fx.skuId, status: 'ACTIVE' } });
    expect(reservations).toBeLessThanOrEqual(1);

    const staff = await actorFor(STAFF.manager);
    const page = await listSalesOrders(staff, LIST);
    expect(page.items.filter((i) => i.id === order.id)).toHaveLength(1);

    const storefront = await listCustomerOrders(c.userId, { page: 1, pageSize: 50 });
    expect(storefront.items.filter((i) => i.id === order.id)).toHaveLength(1);
  });
});
