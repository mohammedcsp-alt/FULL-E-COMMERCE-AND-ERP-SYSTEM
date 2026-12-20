import Link from 'next/link';
import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { BACKORDER_STATUSES, listBackorders } from '@/modules/sales/backorders';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function BackordersPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.BACKORDER_VIEW, '/admin/sales/backorders');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = (BACKORDER_STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as (typeof BACKORDER_STATUSES)[number]) : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listBackorders({ q, status, page, pageSize: 25 });
  const label: Record<string, string> = {
    OPEN: L('مفتوح — بانتظار المخزون', 'Open — awaiting stock'),
    PARTIALLY_ALLOCATED: L('مخصّص جزئياً', 'Partially allocated'),
    ALLOCATED: L('مخصّص بالكامل', 'Fully allocated'),
    FULFILLED: L('مُسلَّم', 'Fulfilled'),
    CANCELLED: L('ملغى', 'Cancelled'),
  };
  const exportHref = `/api/v1/sales/backorders/export?q=${encodeURIComponent(q)}&status=${encodeURIComponent(status)}`;
  return (
    <div className="ops">
      <PageHeader
        title={L('الطلبات المؤجلة', 'Backorders')}
        subtitle={L('كميات الطلبات غير المتوفرة وقت الطلب. تُخصَّص للطلب فور توفر المخزون، حسب الأولوية ثم الأقدمية.', 'Quantities that were unavailable when the order was placed. Stock is allocated as it arrives, by priority, then age.')}
        actions={<a className="btn" href={exportHref}>{L('تصدير CSV', 'Export CSV')}</a>}
      />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="bo-q">{L('رقم الطلب المؤجل أو الطلب أو الرمز', 'Backorder, order or SKU')}</label>
          <input id="bo-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="bo-status">{L('الحالة', 'Status')}</label>
          <select id="bo-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            {BACKORDER_STATUSES.map((s) => (<option key={s} value={s}>{label[s]}</option>))}
          </select>
        </div>
        <div className="adm-filter-actions"><button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button></div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد طلبات مؤجلة مطابقة.', 'No matching backorders.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('الطلب', 'Order')}</th>
                <th>{L('الرمز', 'SKU')}</th>
                <th className="num">{L('المطلوب', 'Requested')}</th>
                <th className="num">{L('مخصّص', 'Allocated')}</th>
                <th className="num">{L('المتبقي', 'Outstanding')}</th>
                <th className="num">{L('الأولوية', 'Priority')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('أُنشئ', 'Created')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="code">{r.backorderNumber}</td>
                  <td className="code">{r.orderNumber}</td>
                  <td className="code">{r.sku}</td>
                  <td className="num">{r.qtyRequested}</td>
                  <td className="num">{r.qtyAllocated}</td>
                  <td className="num">{r.outstanding}</td>
                  <td className="num">{r.priority}</td>
                  <td><Badge tone={r.status === 'FULFILLED' ? 'ok' : r.status === 'CANCELLED' ? 'neutral' : 'warn'}>{label[r.status]}</Badge></td>
                  <td>{formatDateTime(r.createdAt, locale)}</td>
                  <td><Link className="btn btn-small" href={`/admin/sales/backorders/${r.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={25} total={total} basePath="/admin/sales/backorders" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
