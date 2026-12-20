import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { PERMISSIONS } from '@/lib/rbac';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { buildSalesAnalytics, toSalesAnalyticsCsv } from '@/modules/sales/analytics';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);
const REPORT_ONLY = new Set<string>([PERMISSIONS.REPORT_VIEW]);
const REPORT_AND_COST = new Set<string>([PERMISSIONS.REPORT_VIEW, PERMISSIONS.ANALYTICS_COST_VIEW]);

/** A handed-over order (so it has an ISSUED invoice revision 1) for one customer and one SKU. */
async function handedOverOrder(qty = 2) {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('AN COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'analytics fixture' });
  const item = await makeSku({ nameEn: uniq('AN ITEM '), physical: 50 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty }]);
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
  const lines = invoice.lines as unknown as Array<{ sku: string; unitPrice: string; qty: number; lineTotal: string }>;
  return { manager, customerId: order.customerId, orderId: order.id, invoice, line: lines[0], sku: item.sku };
}

/** Creates a credit note row directly (the maker–checker posting path is covered by the credit note tests). */
async function creditNote(f: { invoice: { id: string }; orderId: string; customerId: string; manager: { id: string } }, amount: string, status: 'DRAFT' | 'POSTED', sku: string) {
  return db.creditNote.create({
    data: {
      creditNoteNumber: `CN-AN-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      salesInvoiceId: f.invoice.id,
      orderId: f.orderId,
      customerId: f.customerId,
      status,
      amount,
      reason: 'analytics fixture credit',
      lines: [{ sku, title: 'fixture', qty: 1, amount }],
      createdById: f.manager.id,
      postedAt: status === 'POSTED' ? new Date() : null,
    },
  });
}

describe('V3.4 sales analytics (V34-14, D-SAL-08)', () => {
  it('gross and net sales match the hand-computed values; a draft credit note does not count', async () => {
    const f = await handedOverOrder(2);
    const unit = Number(f.line.unitPrice);
    await creditNote(f, String(unit), 'POSTED', f.sku);
    await creditNote(f, String(unit), 'DRAFT', f.sku);

    const r = await buildSalesAnalytics({ customerId: f.customerId }, REPORT_ONLY);
    expect(r.kpis.grossSales).toBe(String(2 * unit));
    expect(r.kpis.creditNotes).toBe(String(unit));
    expect(r.kpis.netSales).toBe(String(unit));
    expect(r.kpis.discounts).toBe('0');
    expect(r.kpis.orderCount).toBe(1);
    expect(r.kpis.averageOrderValue).toBe(String(unit));
    expect(r.kpis.unitsSold).toBe(2);
    expect(r.kpis.returnRate).toBe(0);
  });

  it('average order value and return rate are null (not a division error) when there are no sales', async () => {
    const customer = await createActiveCustomer('LEVEL_A');
    const r = await buildSalesAnalytics({ customerId: customer.userId }, REPORT_ONLY);
    expect(r.kpis.orderCount).toBe(0);
    expect(r.kpis.averageOrderValue).toBeNull();
    expect(r.kpis.returnRate).toBeNull();
    expect(r.kpis.quotationConversion).toBeNull();
    expect(r.kpis.grossSales).toBe('0');
    expect(r.kpis.netSales).toBe('0');
  });

  it('cost, gross profit and margin are absent without analytics.cost.view, and present (null) with it', async () => {
    const accountant = await actorFor(STAFF.accountant);
    const withoutCost = new Set([...accountant.permissions].filter((p) => p !== PERMISSIONS.ANALYTICS_COST_VIEW));
    withoutCost.add(PERMISSIONS.REPORT_VIEW);
    expect(withoutCost.has(PERMISSIONS.ANALYTICS_COST_VIEW)).toBe(false);

    const f = await handedOverOrder(1);
    const hidden = await buildSalesAnalytics({ customerId: f.customerId }, withoutCost);
    expect('cost' in hidden).toBe(false);
    expect(hidden.products.every((p) => !('costOfGoods' in p) && !('grossProfit' in p))).toBe(true);
    expect(hidden.categories.every((c) => !('grossProfit' in c))).toBe(true);
    expect(toSalesAnalyticsCsv(hidden)).not.toMatch(/costOfGoods|grossProfit|grossMargin/);

    const shown = await buildSalesAnalytics({ customerId: f.customerId }, REPORT_AND_COST);
    expect(shown.cost).toBeDefined();
    expect(shown.cost?.grossProfit).toBeNull();
    expect(shown.cost?.costOfGoods).toBeNull();
    expect(shown.products.every((p) => p.grossProfit === null)).toBe(true);
  });

  it('users without report.view are refused on the server', async () => {
    await expect(buildSalesAnalytics({}, new Set<string>())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('superseded invoices are excluded from every sales figure', async () => {
    const f = await handedOverOrder(2);
    await db.salesInvoice.update({ where: { id: f.invoice.id }, data: { status: 'SUPERSEDED' } });
    const r = await buildSalesAnalytics({ customerId: f.customerId }, REPORT_ONLY);
    expect(r.kpis.grossSales).toBe('0');
    expect(r.kpis.orderCount).toBe(0);
    expect(r.kpis.unitsSold).toBe(0);
    expect(r.products).toHaveLength(0);
  });

  it('customer payments are not revenue: they reduce the open balance only', async () => {
    const f = await handedOverOrder(2);
    const unit = Number(f.line.unitPrice);
    const before = await buildSalesAnalytics({ customerId: f.customerId }, REPORT_ONLY);
    const payment = await db.customerPayment.create({
      data: {
        paymentNumber: `PAY-AN-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        orderId: f.orderId,
        customerId: f.customerId,
        method: 'CASH',
        status: 'RECORDED',
        amount: String(unit),
        receivedAt: new Date(),
        recordedById: f.manager.id,
      },
    });
    await db.paymentAllocation.create({ data: { paymentId: payment.id, invoiceId: f.invoice.id, amount: String(unit) } });

    const after = await buildSalesAnalytics({ customerId: f.customerId }, REPORT_ONLY);
    expect(after.kpis.grossSales).toBe(before.kpis.grossSales);
    expect(after.kpis.netSales).toBe(before.kpis.netSales);
    expect(after.kpis.creditNotes).toBe('0');
    // The open balance is the invoice grand total (goods plus delivery fee) minus payments, so the payment lowers it by exactly `unit`.
    const rowBefore = before.customers.find((c) => c.customerId === f.customerId);
    const rowAfter = after.customers.find((c) => c.customerId === f.customerId);
    expect(rowBefore?.openBalance).toBeDefined();
    expect(rowAfter?.openBalance).toBe(String(Number(rowBefore!.openBalance) - unit));
  });

  it('the CSV export has a UTF-8 BOM and one titled section per table', async () => {
    const f = await handedOverOrder(1);
    const csv = toSalesAnalyticsCsv(await buildSalesAnalytics({ customerId: f.customerId }, REPORT_ONLY));
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    for (const title of ['# KPIs', '# Daily', '# Products', '# Categories', '# Brands', '# Customers', '# Employees', '# Quotations', '# Backorders']) {
      expect(csv).toContain(title);
    }
  });
});
