import Link from 'next/link';
import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listQuotations } from '@/modules/sales/quotations';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;
const STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED', 'CANCELLED'] as const;

export default async function QuotationsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.QUOTATION_VIEW, '/admin/sales/quotations');
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as (typeof STATUSES)[number]) : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listQuotations({ q, status, page, pageSize: PAGE_SIZE });
  const label: Record<string, string> = {
    DRAFT: L('مسودة', 'Draft'), SENT: L('مرسل', 'Sent'), ACCEPTED: L('مقبول', 'Accepted'), REJECTED: L('مرفوض', 'Rejected'),
    EXPIRED: L('منتهي', 'Expired'), CONVERTED: L('محوّل لأمر بيع', 'Converted'), CANCELLED: L('ملغى', 'Cancelled'),
  };
  return (
    <div className="ops">
      <PageHeader
        title={L('عروض الأسعار', 'Quotations')}
        subtitle={L('أسعار مثبتة حسب فئة العميل. لا تحجز العرض مخزوناً ولا ينشئ قيوداً مالية. يُحوَّل إلى أمر بيع بعد القبول.', 'Prices fixed to the customer’s tier. A quotation reserves no stock and posts no money. It converts to a sales order after acceptance.')}
        actions={user.permissions.has(PERMISSIONS.QUOTATION_MANAGE) ? <Link className="btn btn-primary" href="/admin/sales/quotations/new">{L('عرض جديد', 'New quotation')}</Link> : undefined}
      />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="qt-q">{L('رقم العرض أو هاتف العميل', 'Quotation number or customer phone')}</label>
          <input id="qt-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="qt-status">{L('الحالة', 'Status')}</label>
          <select id="qt-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            {STATUSES.map((s) => (<option key={s} value={s}>{label[s]}</option>))}
          </select>
        </div>
        <div className="adm-filter-actions"><button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button></div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد عروض أسعار مطابقة.', 'No matching quotations.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('العميل', 'Customer')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('صالح حتى', 'Valid until')}</th>
                <th>{L('أُنشئ', 'Created')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td className="code">{i.quotationNumber}</td>
                  <td className="code">{i.customerPhone}</td>
                  <td><Badge tone={i.status === 'CONVERTED' || i.status === 'ACCEPTED' ? 'ok' : i.status === 'REJECTED' || i.status === 'CANCELLED' || i.status === 'EXPIRED' ? 'danger' : 'neutral'}>{label[i.status]}</Badge></td>
                  <td>{i.validUntil ? formatDateTime(i.validUntil, locale) : '—'}</td>
                  <td>{formatDateTime(i.createdAt, locale)}</td>
                  <td><Link className="btn btn-small" href={`/admin/sales/quotations/${i.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/sales/quotations" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
