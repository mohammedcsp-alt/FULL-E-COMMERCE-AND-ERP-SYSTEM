import type { ReactNode } from 'react';
import Link from 'next/link';
import { Alert, Card, EmptyState, Money, PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { db } from '@/lib/db';
import { gatePage } from '@/app/admin/_lib/gate';
import { buildSalesAnalytics, parseAnalyticsFilter, type SalesAnalytics } from '@/modules/sales/analytics';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const FILTER_KEYS = ['from', 'to', 'customerId', 'categoryId', 'brandId', 'skuId'] as const;

function pct(v: number | null, locale: 'ar' | 'en'): string {
  if (v === null) return '—';
  return new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en', { style: 'percent', maximumFractionDigits: 1 }).format(v);
}

function DailyChart({ rows, label, empty }: { rows: SalesAnalytics['daily']; label: string; empty: string }) {
  if (rows.length === 0) return <EmptyState>{empty}</EmptyState>;
  const values = rows.map((r) => Math.max(0, Number(r.netSales)));
  const max = Math.max(1, ...values);
  const W = 640;
  const H = 200;
  const pad = 24;
  const slot = (W - pad * 2) / rows.length;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block' }}>
      <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="currentColor" strokeOpacity="0.4" />
      {rows.map((r, i) => {
        const h = ((H - pad * 2) * Math.max(0, Number(r.netSales))) / max;
        const x = pad + i * slot + slot * 0.15;
        return (
          <rect key={r.day} x={x} y={H - pad - h} width={slot * 0.7} height={h} fill="var(--c-primary, #2b6cb0)">
            <title>{`${r.day}: ${r.netSales}`}</title>
          </rect>
        );
      })}
      <text x={pad} y={H - 6} fontSize="11" fill="currentColor">{rows[0].day}</text>
      <text x={W - pad} y={H - 6} fontSize="11" textAnchor="end" fill="currentColor">{rows[rows.length - 1].day}</text>
    </svg>
  );
}

export default async function SalesAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const g = await gatePage(PERMISSIONS.REPORT_VIEW, '/admin/sales/analytics');
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const k of FILTER_KEYS) {
    const v = (sp[k] ?? '').trim();
    if (v) params.set(k, v);
  }
  const canCost = user.permissions.has(PERMISSIONS.ANALYTICS_COST_VIEW);

  const [categories, brands] = await Promise.all([
    db.category.findMany({ select: { id: true, nameEn: true, nameAr: true }, orderBy: { nameEn: 'asc' } }),
    db.brand.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);

  let data: SalesAnalytics | null = null;
  let filterError: string | null = null;
  try {
    data = await buildSalesAnalytics(parseAnalyticsFilter(params), user.permissions);
  } catch (err) {
    if (err instanceof AppError && err.code === 'VALIDATION_ERROR') filterError = L('المرشّحات غير صالحة. تحقق من التواريخ والمعرّفات.', 'The filters are invalid. Check the dates and identifiers.');
    else throw err;
  }

  const withParam = (extra: Record<string, string>) => {
    const q = new URLSearchParams(params);
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    return `?${q.toString()}`;
  };
  const exportHref = `/api/v1/sales/analytics/export${params.toString() ? `?${params.toString()}` : ''}`;
  const k = data?.kpis;
  const kpi = (label: string, node: ReactNode) => (
    <div className="adm-kpi" key={label}>
      <span>{label}</span>
      <strong>{node}</strong>
    </div>
  );

  return (
    <div className="ops">
      <PageHeader
        title={L('تحليلات المبيعات', 'Sales Analytics')}
        subtitle={L(
          'أرقام محسوبة من الفواتير المعتمدة وإشعارات الدائن المرحّلة والمرتجعات المستلمة والمدفوعات. لا تُحسب المدفوعات إيرادات.',
          'Figures computed from ISSUED invoices, POSTED credit notes, CLOSED returns, quotations, backorders and courier statements. Payments are not revenue.',
        )}
        actions={<a className="btn" href={exportHref}>{L('تصدير CSV', 'Export CSV')}</a>}
      />

      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="an-from">{L('من', 'From')}</label>
          <input id="an-from" name="from" type="date" defaultValue={sp.from ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="an-to">{L('إلى', 'To')}</label>
          <input id="an-to" name="to" type="date" defaultValue={sp.to ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="an-customer">{L('معرّف العميل', 'Customer ID')}</label>
          <input id="an-customer" name="customerId" type="text" defaultValue={sp.customerId ?? ''} maxLength={36} />
        </div>
        <div className="field">
          <label htmlFor="an-category">{L('الفئة', 'Category')}</label>
          <select id="an-category" name="categoryId" defaultValue={sp.categoryId ?? ''}>
            <option value="">{L('الكل', 'All')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{localizedName(locale, c.nameAr, c.nameEn)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="an-brand">{L('العلامة', 'Brand')}</label>
          <select id="an-brand" name="brandId" defaultValue={sp.brandId ?? ''}>
            <option value="">{L('الكل', 'All')}</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </div>
        <div className="adm-filter-actions"><button type="submit" className="btn btn-primary">{L('تطبيق', 'Apply')}</button></div>
      </form>

      {filterError ? <Alert>{filterError}</Alert> : null}

      {data && k ? (
        <>
          <section className="adm-kpis" aria-label={L('المؤشرات الرئيسية', 'Key figures')}>
            {kpi(L('إجمالي المبيعات (بضاعة)', 'Gross sales (goods)'), <Money value={k.grossSales} locale={locale} />)}
            {kpi(L('الخصومات', 'Discounts'), <Money value={k.discounts} locale={locale} />)}
            {kpi(L('إشعارات الدائن', 'Credit notes'), <Money value={k.creditNotes} locale={locale} />)}
            {kpi(L('صافي المبيعات', 'Net sales'), <Money value={k.netSales} locale={locale} />)}
            {data.deliveryOperations ? kpi(L('إشعارات التسليم الصادرة', 'Issued delivery notifications'), data.deliveryOperations.issuedNotes) : null}
            {data.deliveryOperations ? kpi(L('طلبات مُسلَّمة كلياً', 'Orders fully delivered'), data.deliveryOperations.ordersFullyDelivered) : null}
            {data.deliveryOperations ? kpi(L('طلبات تسليم جزئي', 'Orders partially delivered'), data.deliveryOperations.ordersPartiallyDelivered) : null}
            {kpi(L('عدد الطلبات', 'Orders'), k.orderCount)}
            {kpi(L('متوسط قيمة الطلب', 'Average order value'), <Money value={k.averageOrderValue} locale={locale} />)}
            {kpi(L('القطع المباعة', 'Units sold'), k.unitsSold)}
            {kpi(L('نسبة المرتجعات', 'Return rate'), pct(k.returnRate, locale))}
            {kpi(L('قيمة المرتجعات', 'Returned value'), <Money value={k.returnValue} locale={locale} />)}
            {kpi(L('رسوم توصيل العملاء', 'Customer delivery fees'), <Money value={k.customerDeliveryFees} locale={locale} />)}
            {kpi(L('إيراد معترف به (مُسلَّم)', 'Recognized revenue (delivered)'), <Money value={k.recognizedRevenue} locale={locale} />)}
            {kpi(L('نسبة تحويل عروض الأسعار', 'Quotation conversion'), pct(k.quotationConversion, locale))}
            {kpi(L('أرصدة العملاء المفتوحة (المعروضين)', 'Open customer balances (listed)'), <Money value={k.customerOpenBalanceListed} locale={locale} />)}
            {canCost && data.cost ? kpi(L('تكلفة البضاعة', 'Cost of goods'), <span className="muted">{L('غير مسجّلة', 'Not recorded')}</span>) : null}
            {canCost && data.cost ? kpi(L('الربح الإجمالي', 'Gross profit'), <span className="muted">{L('غير مسجّل', 'Not recorded')}</span>) : null}
            {canCost && data.cost ? kpi(L('هامش الربح', 'Gross margin'), <span className="muted">{L('غير مسجّل', 'Not recorded')}</span>) : null}
          </section>
          {canCost && data.cost ? <p className="muted">{data.cost.reason}</p> : null}

          <Card title={L('صافي المبيعات اليومي', 'Daily net sales')}>
            <DailyChart rows={data.daily} label={L('مخطط صافي المبيعات اليومي', 'Daily net sales chart')} empty={L('لا توجد مبيعات في هذه الفترة.', 'No sales in this period.')} />
          </Card>

          <Card title={L('المنتجات', 'Products')}>
            {data.products.length === 0 ? (
              <EmptyState>{L('لا توجد بيانات.', 'No data.')}</EmptyState>
            ) : (
              <div className="table-wrap adm-table">
                <table>
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>{L('المنتج', 'Product')}</th>
                      <th>{L('الفئة', 'Category')}</th>
                      <th>{L('العلامة', 'Brand')}</th>
                      <th className="num">{L('القطع', 'Units')}</th>
                      <th className="num">{L('المبيعات', 'Gross')}</th>
                      <th className="num">{L('الإشعارات', 'Credits')}</th>
                      <th className="num">{L('الصافي', 'Net')}</th>
                      <th className="num">{L('المرتجع (قطع)', 'Returned units')}</th>
                      {canCost ? <th className="num">{L('التكلفة', 'Cost')}</th> : null}
                      {canCost ? <th className="num">{L('الربح', 'Profit')}</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.products.map((p) => (
                      <tr key={p.sku}>
                        <td className="code">
                          {p.skuId ? <Link href={`/admin/catalog/${p.skuId}`}>{p.sku}</Link> : p.sku}
                        </td>
                        <td>{localizedName(locale, p.nameAr, p.nameEn) || '—'}</td>
                        <td>{localizedName(locale, p.categoryNameAr, p.categoryNameEn) || '—'}</td>
                        <td>{p.brandName ?? '—'}</td>
                        <td className="num">{p.unitsSold}</td>
                        <td className="num"><Money value={p.grossSales} locale={locale} /></td>
                        <td className="num"><Money value={p.creditNotes} locale={locale} /></td>
                        <td className="num"><Money value={p.netSales} locale={locale} /></td>
                        <td className="num">{p.returnedUnits}</td>
                        {canCost ? <td className="num"><span className="muted">—</span></td> : null}
                        {canCost ? <td className="num"><span className="muted">—</span></td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.productCount > data.products.length ? <p className="muted">{L(`عرض ${data.products.length} من ${data.productCount} منتجاً.`, `Showing ${data.products.length} of ${data.productCount} products.`)}</p> : null}
          </Card>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
            <Card title={L('الفئات', 'Categories')}>
              <SimpleTable
                head={[L('الفئة', 'Category'), L('القطع', 'Units'), L('الصافي', 'Net')]}
                rows={data.categories.map((c) => [localizedName(locale, c.nameAr, c.nameEn) || '—', String(c.unitsSold), <Money key="n" value={c.netSales} locale={locale} />])}
                empty={L('لا توجد بيانات.', 'No data.')}
                link={(i) => (data.categories[i].categoryId ? `?${new URLSearchParams({ ...Object.fromEntries(params), categoryId: data.categories[i].categoryId as string }).toString()}` : null)}
                linkLabel={L('تصفية', 'Filter')}
              />
            </Card>
            <Card title={L('العلامات', 'Brands')}>
              <SimpleTable
                head={[L('العلامة', 'Brand'), L('القطع', 'Units'), L('الصافي', 'Net')]}
                rows={data.brands.map((b) => [b.name ?? L('بدون علامة', 'No brand'), String(b.unitsSold), <Money key="n" value={b.netSales} locale={locale} />])}
                empty={L('لا توجد بيانات.', 'No data.')}
                link={(i) => (data.brands[i].brandId ? `?${new URLSearchParams({ ...Object.fromEntries(params), brandId: data.brands[i].brandId as string }).toString()}` : null)}
                linkLabel={L('تصفية', 'Filter')}
              />
            </Card>
          </div>

          <Card title={L('العملاء', 'Customers')}>
            {data.customers.length === 0 ? (
              <EmptyState>{L('لا توجد بيانات.', 'No data.')}</EmptyState>
            ) : (
              <div className="table-wrap adm-table">
                <table>
                  <thead>
                    <tr>
                      <th>{L('العميل', 'Customer')}</th>
                      <th className="num">{L('الطلبات', 'Orders')}</th>
                      <th className="num">{L('المبيعات', 'Gross')}</th>
                      <th className="num">{L('الإشعارات', 'Credits')}</th>
                      <th className="num">{L('الصافي', 'Net')}</th>
                      <th className="num">{L('الرصيد المفتوح', 'Open balance')}</th>
                      <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers.map((c) => (
                      <tr key={c.customerId}>
                        <td>{localizedName(locale, c.nameAr, c.nameEn) || '—'}</td>
                        <td className="num">{c.orders}</td>
                        <td className="num"><Money value={c.grossSales} locale={locale} /></td>
                        <td className="num"><Money value={c.creditNotes} locale={locale} /></td>
                        <td className="num"><Money value={c.netSales} locale={locale} /></td>
                        <td className="num"><Money value={c.openBalance} locale={locale} /></td>
                        <td>
                          <Link className="btn btn-small" href={`/admin/customers/${c.customerId}`}>{L('فتح', 'Open')}</Link>{' '}
                          <Link className="btn btn-small" href={withParam({ customerId: c.customerId })}>{L('تصفية', 'Filter')}</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={L('الموظفون (من أصدر الفاتورة)', 'Employees (invoice issuer)')}>
            <SimpleTable
              head={[L('الموظف', 'Employee'), L('الفواتير', 'Invoices'), L('الطلبات', 'Orders'), L('المبيعات', 'Gross')]}
              rows={data.employees.map((e) => [localizedName(locale, e.nameAr, e.nameEn) || '—', String(e.invoices), String(e.orders), <Money key="g" value={e.grossSales} locale={locale} />])}
              empty={L('لا توجد بيانات.', 'No data.')}
            />
          </Card>

          {data.courierBalances ? (
            <Card title={L('أرصدة شركات التوصيل', 'Courier balances')}>
              <SimpleTable
                head={[L('الشركة', 'Courier'), L('الشحنات', 'Shipments'), L('COD المتوقع', 'COD expected'), L('COD المحصّل', 'COD collected'), L('مستحق الشركة', 'Courier due'), L('الرصيد الصافي', 'Net position')]}
                rows={data.courierBalances.map((c) => [
                  c.courier,
                  String(c.shipments),
                  <Money key="e" value={c.codExpected} locale={locale} />,
                  <Money key="c" value={c.codCollected} locale={locale} />,
                  <Money key="d" value={c.courierDue} locale={locale} />,
                  <Money key="n" value={c.netPosition} locale={locale} />,
                ])}
                empty={L('لا توجد شحنات في هذه الفترة.', 'No shipments in this period.')}
              />
            </Card>
          ) : null}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
            <Card title={L('عروض الأسعار', 'Quotations')}>
              <SimpleTable
                head={[L('الحالة', 'Status'), L('العدد', 'Count')]}
                rows={Object.entries(data.quotations.counts).map(([s, n]) => [s, String(n)])}
                empty={L('لا توجد بيانات.', 'No data.')}
              />
            </Card>
            <Card title={L('الطلبات المؤجلة', 'Backorders')}>
              <SimpleTable
                head={[L('الحالة', 'Status'), L('العدد', 'Count')]}
                rows={Object.entries(data.backorders.counts).map(([s, n]) => [s, String(n)])}
                empty={L('لا توجد بيانات.', 'No data.')}
              />
              <p className="muted">
                {L(`القطع المطلوبة ${data.backorders.requestedUnits}، المسلّمة ${data.backorders.fulfilledUnits}، الملغاة ${data.backorders.cancelledUnits}، المفتوحة ${data.backorders.openUnits}.`, `Requested ${data.backorders.requestedUnits}, fulfilled ${data.backorders.fulfilledUnits}, cancelled ${data.backorders.cancelledUnits}, open ${data.backorders.openUnits}.`)}
              </p>
            </Card>
          </div>

          <Card title={L('ملاحظات المنهجية', 'Methodology notes')}>
            <ul>
              {data.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Card>
        </>
      ) : null}
    </div>
  );
}

function localizedName(locale: 'ar' | 'en', ar: string | null | undefined, en: string | null | undefined): string {
  return (locale === 'ar' ? ar || en : en || ar) ?? '';
}

function SimpleTable({
  head,
  rows,
  empty,
  link,
  linkLabel,
}: {
  head: string[];
  rows: Array<Array<ReactNode>>;
  empty: string;
  link?: (index: number) => string | null;
  linkLabel?: string;
}) {
  if (rows.length === 0) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className="table-wrap adm-table">
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
            {link ? <th><span className="sr-only">{linkLabel}</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i}>
              {cells.map((c, j) => (
                <td key={j} className={j > 0 ? 'num' : undefined}>{c}</td>
              ))}
              {link ? <td>{link(i) ? <Link className="btn btn-small" href={link(i) as string}>{linkLabel}</Link> : null}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
