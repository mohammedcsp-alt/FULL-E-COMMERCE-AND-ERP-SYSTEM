import 'server-only';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { deliveryOperationsSummary } from './delivery-note-links';
import { errors } from '@/lib/errors';
import { PERMISSIONS } from '@/lib/rbac';
import { courierStatement } from '@/modules/accounting/service';
import { rangeDate } from '@/modules/accounting/views';
import { openBalancesOfOrder } from './payments';

/**
 * Sales analytics (V3.4, SAL-12 family, D-SAL-08 "analytics on authoritative data").
 * Every figure is computed from stored records: ISSUED invoices (lines JSON), POSTED credit notes, CLOSED returns,
 * quotations, backorders, courier statements and payment allocations. Nothing is stored or cached here.
 * The definitions (formulas, date bases, inclusion rules) are in docs/v3.4-sales/SALES_ANALYTICS_DEFINITIONS.md.
 *
 * Permissions: REPORT_VIEW is required for any figure. Cost, gross profit and margin additionally require
 * ANALYTICS_COST_VIEW; without it those keys are omitted from the result entirely (not nulled).
 */

export type AnalyticsFilter = {
  from?: Date;
  to?: Date;
  customerId?: string;
  categoryId?: string;
  brandId?: string;
  skuId?: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO = new Prisma.Decimal(0);
const MAX_ROWS = 100;
const MAX_COURIERS = 50;
const QUOTATION_STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED', 'CANCELLED'] as const;
const BACKORDER_STATUSES = ['OPEN', 'PARTIALLY_ALLOCATED', 'ALLOCATED', 'FULFILLED', 'CANCELLED'] as const;
const COST_NOT_RECORDED =
  'Cost not recorded: the system stores no cost or purchase price for SKUs, order items or invoice lines, so cost, gross profit and margin are null.';

type RawLine = { sku: string; title: string; unitPrice: string; qty: number; lineTotal: string };
type RawCreditLine = { sku: string; qty: number; amount: string };

/** Parses query parameters. Malformed values are rejected (not silently ignored). */
export function parseAnalyticsFilter(sp: URLSearchParams): AnalyticsFilter {
  const dateParam = (name: 'from' | 'to') => {
    const raw = (sp.get(name) ?? '').trim();
    if (!raw) return undefined;
    const d = rangeDate(raw, name === 'from' ? 'start' : 'end');
    if (!d) throw errors.validation(`Invalid ${name} date`);
    return d;
  };
  const idParam = (name: 'customerId' | 'categoryId' | 'brandId' | 'skuId') => {
    const raw = (sp.get(name) ?? '').trim();
    if (!raw) return undefined;
    if (!UUID_RE.test(raw)) throw errors.validation(`Invalid ${name}`);
    return raw;
  };
  const from = dateParam('from');
  const to = dateParam('to');
  if (from && to && from > to) throw errors.validation('from must be on or before to');
  return { from, to, customerId: idParam('customerId'), categoryId: idParam('categoryId'), brandId: idParam('brandId'), skuId: idParam('skuId') };
}

function dateWhere(from?: Date, to?: Date): { gte?: Date; lte?: Date } | undefined {
  return from || to ? { gte: from, lte: to } : undefined;
}

/** Asia/Baghdad calendar day (UTC+3, no DST) of an instant. */
function dayKey(d: Date): string {
  return new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

function linesOf(raw: Prisma.JsonValue): RawLine[] {
  return Array.isArray(raw) ? (raw as unknown as RawLine[]) : [];
}

function creditLinesOf(raw: Prisma.JsonValue): RawCreditLine[] {
  return Array.isArray(raw) ? (raw as unknown as RawCreditLine[]) : [];
}

type Agg = {
  units: number;
  gross: Prisma.Decimal;
  credited: Prisma.Decimal;
  returnedUnits: number;
  returnValue: Prisma.Decimal;
  orders: Set<string>;
  invoices: number;
};

function newAgg(): Agg {
  return { units: 0, gross: ZERO, credited: ZERO, returnedUnits: 0, returnValue: ZERO, orders: new Set(), invoices: 0 };
}

function aggOf(map: Map<string, Agg>, key: string): Agg {
  let a = map.get(key);
  if (!a) {
    a = newAgg();
    map.set(key, a);
  }
  return a;
}

const m = (d: Prisma.Decimal) => d.toFixed(0);
const COST_NULLS = { costOfGoods: null, grossProfit: null, grossMargin: null } as const;

function metricsOf(a: Agg) {
  return {
    unitsSold: a.units,
    grossSales: m(a.gross),
    creditNotes: m(a.credited),
    netSales: m(a.gross.sub(a.credited)),
    returnedUnits: a.returnedUnits,
    returnValue: m(a.returnValue),
  };
}

async function openBalanceOfCustomer(customerId: string): Promise<Prisma.Decimal> {
  const orders = await db.order.findMany({ where: { customerId, invoices: { some: { status: 'ISSUED' } } }, select: { id: true } });
  let open = ZERO;
  for (const o of orders) {
    const b = await openBalancesOfOrder(db, o.id);
    // balance = open − unapplied customer credit; the same figure the customer statement reports
    if (b) open = open.add(b.balance);
  }
  return open;
}

/**
 * Builds every sales analytics figure for one filter. Throws FORBIDDEN without REPORT_VIEW.
 * Cost keys are added only when ANALYTICS_COST_VIEW is held.
 */
export async function buildSalesAnalytics(filter: AnalyticsFilter, permissions: ReadonlySet<string>) {
  if (!permissions.has(PERMISSIONS.REPORT_VIEW)) throw errors.forbidden();
  const canCost = permissions.has(PERMISSIONS.ANALYTICS_COST_VIEW);
  const range = dateWhere(filter.from, filter.to);
  const customerWhere = filter.customerId ? { customerId: filter.customerId } : {};
  const productScoped = !!(filter.categoryId || filter.brandId || filter.skuId);

  // Product scope: the SKUs that match the category / brand / SKU filters. Matching is by SKU code on invoice lines.
  const scopeSkus = productScoped
    ? await db.sku.findMany({
        where: {
          ...(filter.skuId ? { id: filter.skuId } : {}),
          ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
          ...(filter.brandId ? { brandId: filter.brandId } : {}),
        },
        select: { id: true, sku: true },
      })
    : null;
  const scopeCodes = scopeSkus ? new Set(scopeSkus.map((s) => s.sku)) : null;
  const scopeSkuIds = scopeSkus ? scopeSkus.map((s) => s.id) : null;
  const inScope = (code: string) => scopeCodes === null || scopeCodes.has(code);

  // 1. Raw authoritative records.
  const invoices = await db.salesInvoice.findMany({
    where: { status: 'ISSUED', issuedAt: range, ...(filter.customerId ? { order: { customerId: filter.customerId } } : {}) },
    select: {
      orderId: true,
      issuedAt: true,
      issuedById: true,
      customerDeliveryFee: true,
      lines: true,
      order: { select: { customerId: true, shipment: { select: { deliveryStatus: true } } } },
    },
  });
  const notes = await db.creditNote.findMany({
    where: { status: 'POSTED', postedAt: range, invoice: { status: 'ISSUED' }, ...customerWhere },
    select: {
      customerId: true,
      amount: true,
      lines: true,
      postedAt: true,
      order: { select: { shipment: { select: { deliveryStatus: true } } } },
    },
  });
  // A return counts when it is CLOSED (every line inspected) and its physical receipt date is in range.
  const returns = await db.salesReturn.findMany({
    where: { status: 'CLOSED', receivedAt: range, invoice: { status: 'ISSUED' }, ...(filter.customerId ? { order: { customerId: filter.customerId } } : {}) },
    select: {
      order: { select: { customerId: true } },
      invoice: { select: { lines: true } },
      lines: { select: { sku: true, receivedQty: true } },
    },
  });

  const codes = new Set<string>();
  for (const inv of invoices) for (const l of linesOf(inv.lines)) codes.add(l.sku);
  for (const n of notes) for (const l of creditLinesOf(n.lines)) codes.add(l.sku);
  for (const r of returns) for (const l of r.lines) codes.add(l.sku);
  const skuRows = codes.size
    ? await db.sku.findMany({
        where: { sku: { in: [...codes] } },
        select: {
          id: true,
          sku: true,
          nameEn: true,
          nameAr: true,
          categoryId: true,
          brandId: true,
          category: { select: { nameEn: true, nameAr: true } },
          brand: { select: { name: true } },
        },
      })
    : [];
  const skuInfo = new Map<string, (typeof skuRows)[number]>(skuRows.map((s) => [s.sku, s] as const));

  // 2. Aggregation.
  const products = new Map<string, Agg>();
  const customers = new Map<string, Agg>();
  const employees = new Map<string, Agg>();
  const orderIds = new Set<string>();
  const daily = new Map<string, { gross: Prisma.Decimal; credits: Prisma.Decimal }>();
  const dayEntry = (day: string) => {
    let e = daily.get(day);
    if (!e) {
      e = { gross: ZERO, credits: ZERO };
      daily.set(day, e);
    }
    return e;
  };
  let gross = ZERO;
  let grossDelivered = ZERO;
  let units = 0;
  let deliveryFees = ZERO;

  for (const inv of invoices) {
    const included = linesOf(inv.lines).filter((l) => inScope(l.sku));
    if (included.length === 0) continue;
    const customerId = inv.order.customerId;
    const delivered = inv.order.shipment?.deliveryStatus === 'DELIVERED_REPORTED';
    orderIds.add(inv.orderId);
    if (!productScoped) deliveryFees = deliveryFees.add(inv.customerDeliveryFee);
    const day = dayEntry(dayKey(inv.issuedAt));
    const cust = aggOf(customers, customerId);
    cust.orders.add(inv.orderId);
    cust.invoices += 1;
    const emp = aggOf(employees, inv.issuedById ?? 'system');
    emp.invoices += 1;
    emp.orders.add(inv.orderId);
    for (const l of included) {
      const lt = new Prisma.Decimal(l.lineTotal);
      gross = gross.add(lt);
      if (delivered) grossDelivered = grossDelivered.add(lt);
      units += l.qty;
      day.gross = day.gross.add(lt);
      const p = aggOf(products, l.sku);
      p.units += l.qty;
      p.gross = p.gross.add(lt);
      cust.units += l.qty;
      cust.gross = cust.gross.add(lt);
      emp.units += l.qty;
      emp.gross = emp.gross.add(lt);
    }
  }

  let creditsTotal = ZERO;
  let creditsDelivered = ZERO;
  for (const n of notes) {
    const cl = creditLinesOf(n.lines);
    // Unscoped: the stored note amount. Product-scoped: only the in-scope lines.
    const amount = productScoped ? cl.filter((l) => inScope(l.sku)).reduce((acc, l) => acc.add(new Prisma.Decimal(l.amount)), ZERO) : n.amount;
    if (amount.isZero()) continue;
    const delivered = n.order.shipment?.deliveryStatus === 'DELIVERED_REPORTED';
    creditsTotal = creditsTotal.add(amount);
    if (delivered) creditsDelivered = creditsDelivered.add(amount);
    const cust = aggOf(customers, n.customerId);
    cust.credited = cust.credited.add(amount);
    const day = dayEntry(dayKey(n.postedAt ?? new Date()));
    day.credits = day.credits.add(amount);
    for (const l of cl) {
      if (!inScope(l.sku)) continue;
      const p = aggOf(products, l.sku);
      p.credited = p.credited.add(new Prisma.Decimal(l.amount));
    }
  }

  let returnedUnits = 0;
  let returnValue = ZERO;
  let unpricedReturnLines = 0;
  for (const r of returns) {
    const priceOf = new Map<string, Prisma.Decimal>(linesOf(r.invoice.lines).map((l) => [l.sku, new Prisma.Decimal(l.unitPrice)] as const));
    for (const l of r.lines) {
      if (!l.receivedQty || !inScope(l.sku)) continue;
      const price = priceOf.get(l.sku);
      if (!price) unpricedReturnLines += 1;
      const value = price ? price.mul(l.receivedQty) : ZERO;
      returnedUnits += l.receivedQty;
      returnValue = returnValue.add(value);
      const p = aggOf(products, l.sku);
      p.returnedUnits += l.receivedQty;
      p.returnValue = p.returnValue.add(value);
      const c = aggOf(customers, r.order.customerId);
      c.returnedUnits += l.receivedQty;
      c.returnValue = c.returnValue.add(value);
    }
  }

  // 3. KPIs.
  const netSales = gross.sub(creditsTotal);
  const orderCount = orderIds.size;
  const averageOrderValue = orderCount === 0 ? null : netSales.div(orderCount).toFixed(0);
  const returnRate = units === 0 ? null : Number((returnedUnits / units).toFixed(4));
  // Recognized revenue: goods of current invoices whose order has a DELIVERED_REPORTED courier outcome, less posted
  // credit notes on those orders. Conservative: partially rejected, rejected, returned and not-yet-reported orders are excluded.
  const recognizedRevenue = grossDelivered.sub(creditsDelivered);

  // 4. Quotations (created in range; product scope limits to quotations that include a matching SKU).
  const quoteGroups = await db.quotation.groupBy({
    by: ['status'],
    where: {
      createdAt: range,
      ...customerWhere,
      ...(scopeSkuIds ? { items: { some: { skuId: { in: scopeSkuIds } } } } : {}),
    },
    _count: { _all: true },
  });
  const quoteCounts: Record<string, number> = Object.fromEntries(QUOTATION_STATUSES.map((s) => [s, 0]));
  for (const g of quoteGroups) quoteCounts[g.status] = g._count._all;
  const quoteDenominator = quoteCounts.SENT + quoteCounts.ACCEPTED + quoteCounts.REJECTED + quoteCounts.EXPIRED + quoteCounts.CONVERTED;
  const quotationConversion = quoteDenominator === 0 ? null : Number((quoteCounts.CONVERTED / quoteDenominator).toFixed(4));

  // 5. Backorders (created in range).
  const boGroups = await db.backorder.groupBy({
    by: ['status'],
    where: { createdAt: range, ...customerWhere, ...(scopeSkuIds ? { skuId: { in: scopeSkuIds } } : {}) },
    _count: { _all: true },
    _sum: { qtyRequested: true, qtyFulfilled: true, qtyCancelled: true },
  });
  const boCounts: Record<string, number> = Object.fromEntries(BACKORDER_STATUSES.map((s) => [s, 0]));
  let boRequested = 0;
  let boFulfilled = 0;
  let boCancelled = 0;
  for (const g of boGroups) {
    boCounts[g.status] = g._count._all;
    boRequested += g._sum.qtyRequested ?? 0;
    boFulfilled += g._sum.qtyFulfilled ?? 0;
    boCancelled += g._sum.qtyCancelled ?? 0;
  }

  // 6. Courier balances: reuse the accounting statement. Not filterable by customer or product, so omitted when those are set.
  let courierBalances: Array<{
    courierId: string;
    courier: string;
    shipments: number;
    codExpected: string;
    codCollected: string | null;
    customerDeliveryFees: string;
    courierFeesDeductedFromCod: string;
    courierFeesPayableSeparately: string;
    courierFeePayments: string;
    courierFeesOutstanding: string;
    courierDue: string;
    transfersReceived: string;
    merchantOutstanding: string;
    netPosition: string;
  }> | null = null;
  if (!filter.customerId && !productScoped) {
    const couriers = await db.courierShipment.findMany({ where: { handedOverAt: range }, distinct: ['courierId'], select: { courierId: true }, take: MAX_COURIERS });
    courierBalances = [];
    for (const c of couriers) {
      const st = await courierStatement(c.courierId, { from: filter.from, to: filter.to });
      courierBalances.push({ courierId: c.courierId, courier: st.courier.name, shipments: st.shipments.length, ...st.totals });
    }
  }

  // 7. Reference data for names and labels.
  const userIds = [...customers.keys(), ...[...employees.keys()].filter((k) => k !== 'system')];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullNameEn: true, fullNameAr: true } }) : [];
  const userById = new Map(users.map((u) => [u.id, u] as const));

  // 8. Tables.
  const productRows = [...products.entries()]
    .map(([code, a]) => {
      const s = skuInfo.get(code);
      return {
        sku: code,
        skuId: s?.id ?? null,
        nameEn: s?.nameEn ?? null,
        nameAr: s?.nameAr ?? null,
        categoryId: s?.categoryId ?? null,
        categoryNameEn: s?.category.nameEn ?? null,
        categoryNameAr: s?.category.nameAr ?? null,
        brandId: s?.brandId ?? null,
        brandName: s?.brand?.name ?? null,
        ...metricsOf(a),
        netRaw: a.gross.sub(a.credited),
        ...(canCost ? COST_NULLS : {}),
      };
    })
    .sort((x, y) => y.netRaw.comparedTo(x.netRaw));
  const productCount = productRows.length;
  const productsTruncated = productCount > MAX_ROWS;

  const rollup = (keyOf: (code: string) => string) => {
    const out = new Map<string, Agg>();
    for (const [code, a] of products) {
      const t = aggOf(out, keyOf(code));
      t.units += a.units;
      t.gross = t.gross.add(a.gross);
      t.credited = t.credited.add(a.credited);
      t.returnedUnits += a.returnedUnits;
      t.returnValue = t.returnValue.add(a.returnValue);
    }
    return out;
  };
  const categoryAgg = rollup((code) => skuInfo.get(code)?.categoryId ?? 'none');
  const brandAgg = rollup((code) => skuInfo.get(code)?.brandId ?? 'none');
  const categoryRows = [...categoryAgg.entries()].map(([key, a]) => {
    const sample = productRows.find((p) => p.categoryId === key);
    return {
      categoryId: key === 'none' ? null : key,
      nameEn: sample?.categoryNameEn ?? null,
      nameAr: sample?.categoryNameAr ?? null,
      ...metricsOf(a),
      ...(canCost ? COST_NULLS : {}),
    };
  });
  const brandRows = [...brandAgg.entries()].map(([key, a]) => {
    const sample = productRows.find((p) => p.brandId === key);
    return {
      brandId: key === 'none' ? null : key,
      name: sample?.brandName ?? null,
      ...metricsOf(a),
      ...(canCost ? COST_NULLS : {}),
    };
  });

  const customerEntries = [...customers.entries()]
    .map(([id, a]) => ({ id, a, net: a.gross.sub(a.credited) }))
    .sort((x, y) => y.net.comparedTo(x.net));
  const customersTruncated = customerEntries.length > MAX_ROWS;
  const customerRows = [];
  for (const { id, a } of customerEntries.slice(0, MAX_ROWS)) {
    const u = userById.get(id);
    customerRows.push({
      customerId: id,
      nameEn: u?.fullNameEn ?? null,
      nameAr: u?.fullNameAr ?? null,
      orders: a.orders.size,
      ...metricsOf(a),
      openBalance: m(await openBalanceOfCustomer(id)),
      ...(canCost ? COST_NULLS : {}),
    });
  }
  const customerOpenBalanceListed = customerRows.reduce((acc, r) => acc.add(r.openBalance), ZERO);

  const employeeRows = [...employees.entries()].map(([id, a]) => {
    const u = id === 'system' ? undefined : userById.get(id);
    return {
      employeeId: id === 'system' ? null : id,
      nameEn: id === 'system' ? 'System' : (u?.fullNameEn ?? null),
      nameAr: id === 'system' ? 'النظام' : (u?.fullNameAr ?? null),
      invoices: a.invoices,
      orders: a.orders.size,
      grossSales: m(a.gross),
    };
  });

  const dailyRows = [...daily.entries()]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([day, e]) => ({ day, grossSales: m(e.gross), creditNotes: m(e.credits), netSales: m(e.gross.sub(e.credits)) }));

  const notes_: string[] = [
    'Discounts: invoice lines store no discount field, so discounts are reported as 0. No line discounts are implemented.',
    'Payments (customer cash and bank transfers) are not revenue and are excluded from every sales figure.',
    'Courier COD collections are not revenue; they appear only in courier balances.',
  ];
  if (canCost) notes_.push(COST_NOT_RECORDED);
  if (filter.customerId || productScoped) notes_.push('Courier balances are not filtered by customer or product, so they are omitted for this filter.');
  if (unpricedReturnLines > 0) notes_.push(`${unpricedReturnLines} returned line(s) had no matching invoice line; their value is counted as 0.`);
  if (productsTruncated) notes_.push(`Product table shows the top ${MAX_ROWS} of ${productCount} products.`);
  if (customersTruncated) notes_.push(`Customer table shows the top ${MAX_ROWS} of ${customerEntries.length} customers; customer open balance covers only listed customers.`);

  // Delivery notifications are order-level documents: the summary applies the date and customer filters only.
  const deliveryOperations = productScoped ? null : await deliveryOperationsSummary(filter.from ?? null, filter.to ?? null, filter.customerId);
  return {
    deliveryOperations,
    generatedAt: new Date().toISOString(),
    currency: 'IQD' as const,
    filter: {
      from: filter.from?.toISOString() ?? null,
      to: filter.to?.toISOString() ?? null,
      customerId: filter.customerId ?? null,
      categoryId: filter.categoryId ?? null,
      brandId: filter.brandId ?? null,
      skuId: filter.skuId ?? null,
    },
    kpis: {
      grossSales: m(gross),
      discounts: '0',
      creditNotes: m(creditsTotal),
      netSales: m(netSales),
      orderCount,
      averageOrderValue,
      unitsSold: units,
      returnedUnits,
      returnValue: m(returnValue),
      returnRate,
      customerDeliveryFees: m(deliveryFees),
      recognizedRevenue: m(recognizedRevenue),
      quotationConversion,
      customerOpenBalanceListed: m(customerOpenBalanceListed),
    },
    ...(canCost
      ? {
          cost: {
            costOfGoods: null as null,
            grossProfit: null as null,
            grossMargin: null as null,
            reason: COST_NOT_RECORDED,
          },
        }
      : {}),
    quotations: { counts: quoteCounts, conversionRate: quotationConversion },
    backorders: {
      counts: boCounts,
      requestedUnits: boRequested,
      fulfilledUnits: boFulfilled,
      cancelledUnits: boCancelled,
      openUnits: Math.max(0, boRequested - boFulfilled - boCancelled),
    },
    daily: dailyRows,
    products: productRows.slice(0, MAX_ROWS).map(({ netRaw: _n, ...row }) => row),
    productCount,
    categories: categoryRows,
    brands: brandRows,
    customers: customerRows,
    employees: employeeRows,
    courierBalances,
    notes: notes_,
  };
}

export type SalesAnalytics = Awaited<ReturnType<typeof buildSalesAnalytics>>;

/* ------------------------------------------------------------ CSV */

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Neutralise spreadsheet formulas for text that starts with a formula character (numbers are left as they are).
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Renders the analytics as CSV: one section per table. Each section is a blank line, a "# section" title line,
 * a column header line and the rows. Cost columns exist only when the data was built with cost permission.
 */
export function toSalesAnalyticsCsv(data: SalesAnalytics): string {
  const sections: Array<{ title: string; columns: string[]; rows: unknown[][] }> = [];
  const k = data.kpis;
  const kpiRows: unknown[][] = [
    ['grossSales', k.grossSales],
    ['discounts', k.discounts],
    ['creditNotes', k.creditNotes],
    ['netSales', k.netSales],
    ['orderCount', k.orderCount],
    ['averageOrderValue', k.averageOrderValue],
    ['unitsSold', k.unitsSold],
    ['returnedUnits', k.returnedUnits],
    ['returnValue', k.returnValue],
    ['returnRate', k.returnRate],
    ['customerDeliveryFees', k.customerDeliveryFees],
    ['recognizedRevenue', k.recognizedRevenue],
    ['quotationConversion', k.quotationConversion],
    ['customerOpenBalanceListed', k.customerOpenBalanceListed],
  ];
  if (data.cost) {
    kpiRows.push(['costOfGoods', ''], ['grossProfit', ''], ['grossMargin', ''], ['costReason', data.cost.reason]);
  }
  sections.push({ title: 'KPIs', columns: ['metric', 'value'], rows: kpiRows });
  sections.push({
    title: 'Daily',
    columns: ['day', 'grossSales', 'creditNotes', 'netSales'],
    rows: data.daily.map((d) => [d.day, d.grossSales, d.creditNotes, d.netSales]),
  });
  const metricCols = ['unitsSold', 'grossSales', 'creditNotes', 'netSales', 'returnedUnits', 'returnValue'];
  const costCols = data.cost ? ['costOfGoods', 'grossProfit', 'grossMargin'] : [];
  const pick = (row: Record<string, unknown>, cols: string[]) => cols.map((c) => row[c]);
  sections.push({
    title: 'Products',
    columns: ['sku', 'nameEn', 'categoryNameEn', 'brandName', ...metricCols, ...costCols],
    rows: data.products.map((p) => [p.sku, p.nameEn, p.categoryNameEn, p.brandName, ...pick(p, [...metricCols, ...costCols])]),
  });
  sections.push({
    title: 'Categories',
    columns: ['nameEn', ...metricCols, ...costCols],
    rows: data.categories.map((c) => [c.nameEn, ...pick(c, [...metricCols, ...costCols])]),
  });
  sections.push({
    title: 'Brands',
    columns: ['name', ...metricCols, ...costCols],
    rows: data.brands.map((b) => [b.name, ...pick(b, [...metricCols, ...costCols])]),
  });
  sections.push({
    title: 'Customers',
    columns: ['nameEn', 'orders', ...metricCols, 'openBalance', ...costCols],
    rows: data.customers.map((c) => [c.nameEn, c.orders, ...pick(c, [...metricCols, 'openBalance', ...costCols])]),
  });
  sections.push({
    title: 'Employees',
    columns: ['nameEn', 'invoices', 'orders', 'grossSales'],
    rows: data.employees.map((e) => [e.nameEn, e.invoices, e.orders, e.grossSales]),
  });
  if (data.courierBalances) {
    sections.push({
      title: 'Couriers',
      columns: ['courier', 'shipments', 'codExpected', 'codCollected', 'customerDeliveryFees', 'courierFeesDeductedFromCod', 'courierFeesPayableSeparately', 'courierFeePayments', 'courierFeesOutstanding', 'courierDue', 'transfersReceived', 'merchantOutstanding', 'netPosition'],
      rows: data.courierBalances.map((c) => [c.courier, c.shipments, c.codExpected, c.codCollected, c.customerDeliveryFees, c.courierFeesDeductedFromCod, c.courierFeesPayableSeparately, c.courierFeePayments, c.courierFeesOutstanding, c.courierDue, c.transfersReceived, c.merchantOutstanding, c.netPosition]),
    });
  }
  sections.push({
    title: 'Quotations',
    columns: ['status', 'count'],
    rows: Object.entries(data.quotations.counts),
  });
  sections.push({
    title: 'Backorders',
    columns: ['status', 'count'],
    rows: Object.entries(data.backorders.counts),
  });

  const out: string[] = [];
  sections.forEach((sec, i) => {
    if (i > 0) out.push('');
    out.push(csvCell(`# ${sec.title}`));
    out.push(sec.columns.map(csvCell).join(','));
    for (const r of sec.rows) out.push(r.map(csvCell).join(','));
  });
  return `\uFEFF${out.join('\r\n')}\r\n`;
}
