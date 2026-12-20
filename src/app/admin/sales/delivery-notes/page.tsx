import Link from 'next/link';
import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listDeliveryNotes } from '@/modules/sales/delivery-notes';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;

export default async function DeliveryNotesPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_VIEW, '/admin/sales/delivery-notes');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = sp.status === 'ISSUED' || sp.status === 'CANCELLED' ? sp.status : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listDeliveryNotes({ q, status, page, pageSize: PAGE_SIZE });
  return (
    <div className="ops">
      <PageHeader
        title={L('إشعارات التسليم', 'Delivery Notes')}
        subtitle={L('مستندات تسليم بالكميات والمستلم دون أسعار. تُصدر من صفحة الفاتورة.', 'Dispatch documents with quantities and recipient, without prices. Issued from the invoice page.')}
      />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="dn-q">{L('رقم الإشعار أو الطلب', 'Delivery note or order number')}</label>
          <input id="dn-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="dn-status">{L('الحالة', 'Status')}</label>
          <select id="dn-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            <option value="ISSUED">{L('صادر', 'Issued')}</option>
            <option value="CANCELLED">{L('ملغى', 'Cancelled')}</option>
          </select>
        </div>
        <div className="adm-filter-actions">
          <button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button>
        </div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد إشعارات تسليم مطابقة.', 'No matching delivery notes.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('الطلب', 'Order')}</th>
                <th className="num">{L('البنود', 'Lines')}</th>
                <th>{L('شركة التوصيل', 'Courier')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('التاريخ', 'Issued')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id}>
                  <td className="code">{d.deliveryNoteNumber}</td>
                  <td className="code">{d.orderNumber}</td>
                  <td className="num">{d.lineCount}</td>
                  <td>{d.courierName ?? '—'}</td>
                  <td><Badge tone={d.status === 'ISSUED' ? 'ok' : 'neutral'}>{d.status === 'ISSUED' ? L('صادر', 'Issued') : L('ملغى', 'Cancelled')}</Badge></td>
                  <td>{formatDateTime(d.issuedAt, locale)}</td>
                  <td><Link className="btn btn-small" href={`/admin/sales/delivery-notes/${d.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/sales/delivery-notes" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
