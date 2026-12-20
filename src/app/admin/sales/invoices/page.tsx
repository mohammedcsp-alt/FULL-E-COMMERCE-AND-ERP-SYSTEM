import Link from 'next/link';
import { PageHeader, Pagination, Money, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listSalesInvoices } from '@/modules/sales/invoices';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;
const STATUSES = ['ISSUED', 'SUPERSEDED'] as const;

export default async function SalesInvoicesPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.FINANCE_VIEW, '/admin/sales/invoices');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as 'ISSUED' | 'SUPERSEDED') : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listSalesInvoices({ q, status, page, pageSize: PAGE_SIZE });
  const filtered = Boolean(q || status);

  return (
    <div className="ops">
      <PageHeader
        title={L('الفواتير', 'Sales Invoices')}
        subtitle={L('فاتورة واحدة لكل طلب عند التسليم للشركة، وكل تعديل على البضاعة يصدر مراجعة جديدة. الفواتير السابقة تبقى محفوظة.', 'One invoice per order at handover; each goods change issues a new revision. Earlier revisions are kept.')}
      />
      <div className="adm-kpis">
        <div className="adm-kpi">
          <span>{filtered ? L('الفواتير المطابقة', 'Matching invoices') : L('إجمالي الفواتير', 'Total invoices')}</span>
          <strong>{total}</strong>
        </div>
      </div>
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="inv-q">{L('رقم الفاتورة أو الطلب', 'Invoice or order number')}</label>
          <input id="inv-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="inv-status">{L('الحالة', 'Status')}</label>
          <select id="inv-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            <option value="ISSUED">{L('صادرة', 'Issued')}</option>
            <option value="SUPERSEDED">{L('مستبدلة بمراجعة لاحقة', 'Superseded')}</option>
          </select>
        </div>
        <div className="adm-filter-actions">
          <button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button>
          {filtered && <Link className="btn" href="/admin/sales/invoices">{L('مسح', 'Clear')}</Link>}
        </div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد فواتير مطابقة.', 'No matching invoices.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('رقم الفاتورة', 'Invoice no.')}</th>
                <th>{L('الطلب', 'Order')}</th>
                <th>{L('العميل', 'Customer')}</th>
                <th className="num">{L('المراجعة', 'Revision')}</th>
                <th className="num">{L('الإجمالي', 'Total')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('صدرت', 'Issued')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td className="code">{i.invoiceNumber}</td>
                  <td className="code">{i.orderNumber}</td>
                  <td className="code">{i.customerPhone}</td>
                  <td className="num">{i.revision}</td>
                  <td className="num"><Money value={i.grandTotal} locale={locale} /></td>
                  <td>{i.status === 'ISSUED' ? <Badge tone="ok">{L('صادرة', 'Issued')}</Badge> : <Badge tone="warn">{L('مستبدلة', 'Superseded')}</Badge>}</td>
                  <td>{formatDateTime(i.issuedAt, locale)}</td>
                  <td>
                    <Link className="btn btn-small" href={`/admin/sales/invoices/${i.id}`}>{L('فتح', 'Open')}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/sales/invoices" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
