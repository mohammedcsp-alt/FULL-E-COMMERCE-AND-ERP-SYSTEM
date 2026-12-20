import Link from 'next/link';
import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listReturns } from '@/modules/sales/returns';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const STATUSES = ['REQUESTED', 'APPROVED', 'RECEIVED', 'CLOSED', 'REJECTED', 'CANCELLED'] as const;

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.RETURN_VIEW, '/admin/sales/returns');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as (typeof STATUSES)[number]) : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listReturns({ q, status, page, pageSize: 25 });
  const label: Record<string, string> = {
    REQUESTED: L('بانتظار الاعتماد', 'Awaiting approval'),
    APPROVED: L('معتمد — بانتظار الاستلام', 'Approved — awaiting receipt'),
    RECEIVED: L('مستلم — بانتظار الفحص', 'Received — awaiting inspection'),
    CLOSED: L('مغلق', 'Closed'),
    REJECTED: L('مرفوض', 'Rejected'),
    CANCELLED: L('ملغى', 'Cancelled'),
  };
  return (
    <div className="ops">
      <PageHeader
        title={L('المرتجعات', 'Sales Returns')}
        subtitle={L('طلب، اعتماد من شخص ثانٍ، استلام فعلي، ثم فحص. لا يُعاد الصنف للمخزون إلا بعد الفحص ولمرة واحدة.', 'Request, second-person approval, physical receipt, then inspection. Goods return to stock only after inspection, once.')}
      />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="rt-q">{L('رقم المرتجع أو الطلب', 'Return or order number')}</label>
          <input id="rt-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="rt-status">{L('الحالة', 'Status')}</label>
          <select id="rt-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            {STATUSES.map((s) => (<option key={s} value={s}>{label[s]}</option>))}
          </select>
        </div>
        <div className="adm-filter-actions"><button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button></div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد مرتجعات مطابقة.', 'No matching returns.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('الطلب', 'Order')}</th>
                <th className="num">{L('الوحدات', 'Units')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('طُلب', 'Requested')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="code">{r.returnNumber}</td>
                  <td className="code">{r.orderNumber}</td>
                  <td className="num">{r.units}</td>
                  <td><Badge tone={r.status === 'CLOSED' ? 'ok' : r.status === 'REJECTED' || r.status === 'CANCELLED' ? 'neutral' : 'warn'}>{label[r.status]}</Badge></td>
                  <td>{formatDateTime(r.requestedAt, locale)}</td>
                  <td><Link className="btn btn-small" href={`/admin/sales/returns/${r.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={25} total={total} basePath="/admin/sales/returns" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
