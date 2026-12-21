import Link from 'next/link';
import { PageHeader, Badge, EmptyState, Pagination, Card } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { listStockCounts } from '@/modules/inventory/counts';
import { gatePage } from '../../_lib/gate';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;

export default async function StockCountsPage({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.INVENTORY_VIEW, '/admin/inventory/counts');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const sp = await searchParams;
  const status = sp.status === 'OPEN' || sp.status === 'CLOSED' ? sp.status : undefined;
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { rows, total } = await listStockCounts({ status, page, pageSize: PAGE_SIZE });
  const canManage = user.permissions.has(PERMISSIONS.INVENTORY_COUNT_MANAGE);

  return (
    <div className="ops ops-inventory">
      <PageHeader title={L('جرد المخزون', 'Stock counts')} subtitle={L('الجرد لا يغيّر المخزون إلا بعد موافقة مسؤول آخر على الفروقات.', 'Counts change stock only after a different approver accepts the variances.')} />

      {canManage && (
        <Card title={L('بدء جرد جديد', 'Open a new count')}>
          <ApiForm
            endpoint="/api/v1/admin/inventory/counts"
            successHref="/admin/inventory/counts"
            submitLabel={L('بدء الجرد', 'Open count')}
            busyLabel={L('جارٍ الإنشاء…', 'Creating…')}
            successMessage={L('تم بدء الجرد.', 'Count opened.')}
            fields={[
              { name: 'skuCodes', label: L('رموز SKU', 'SKU codes'), type: 'textarea', required: true, dir: 'ltr', help: L('افصل بين الرموز بفاصلة أو مسافة أو سطر جديد.', 'Separate codes with commas, spaces or new lines.') },
              { name: 'note', label: L('ملاحظة', 'Note') },
            ]}
          />
        </Card>
      )}

      <div className="adm-filters">
        <Link className={status === undefined ? 'btn btn-primary' : 'btn'} href="/admin/inventory/counts">{L('الكل', 'All')}</Link>
        <Link className={status === 'OPEN' ? 'btn btn-primary' : 'btn'} href="/admin/inventory/counts?status=OPEN">{L('مفتوحة', 'Open')}</Link>
        <Link className={status === 'CLOSED' ? 'btn btn-primary' : 'btn'} href="/admin/inventory/counts?status=CLOSED">{L('مغلقة', 'Closed')}</Link>
      </div>

      {rows.length === 0 ? (
        <EmptyState>{L('لا توجد جلسات جرد', 'No count sessions')}</EmptyState>
      ) : (
        <table className="adm-table">
          <thead>
            <tr>
              <th>{L('الرمز', 'Code')}</th>
              <th>{L('الحالة', 'Status')}</th>
              <th>{L('الأسطر', 'Lines')}</th>
              <th>{L('فُتح', 'Opened')}</th>
              <th>{L('أُغلق', 'Closed')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/admin/inventory/counts/${r.id}`} className="code">{r.code}</Link></td>
                <td><Badge tone={r.status === 'OPEN' ? 'warn' : 'neutral'}>{r.status === 'OPEN' ? L('مفتوح', 'Open') : L('مغلق', 'Closed')}</Badge></td>
                <td>{r._count.lines}</td>
                <td>{formatDateTime(r.openedAt, g.locale)}</td>
                <td>{r.closedAt ? formatDateTime(r.closedAt, g.locale) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/inventory/counts" params={{ status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
