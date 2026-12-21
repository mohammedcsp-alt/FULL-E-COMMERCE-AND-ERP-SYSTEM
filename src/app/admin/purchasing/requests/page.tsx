import { PageHeader, Card, EmptyState, Pagination } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '../../_lib/gate';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';
const PAGE_SIZE = 25;

export default async function PurchaseRequestsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/requests');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const page = Math.max(1, Number((await searchParams).page ?? 1) || 1);
  const [rows, total] = await Promise.all([
    db.purchaseRequest.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { _count: { select: { lines: true } } } }),
    db.purchaseRequest.count(),
  ]);
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  return (
    <div className="ops">
      <PageHeader title={L('طلبات الشراء', 'Purchase requests')} subtitle={L('حاجة داخلية للمخزون. تحتاج اعتماداً من مستخدم آخر، ثم تُحوَّل إلى طلب عروض أسعار.', 'Internal need for stock. Needs approval by another user, then converts to an RFQ.')} />
      {rows.length === 0 ? (
        <EmptyState>{L('لا توجد طلبات شراء بعد.', 'No purchase requests yet.')}</EmptyState>
      ) : (
        <table className="adm-table">
          <thead><tr><th>{L('الرقم', 'Code')}</th><th>{L('الحالة', 'Status')}</th><th>{L('البنود', 'Lines')}</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="code">{r.code}</td>
                <td>{r.status}</td>
                <td>{r._count.lines}</td>
                <td><a href={`/admin/purchasing/requests/${r.id}`}>{L('فتح', 'Open')}</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/purchasing/requests" params={{}} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
      {canManage && (
        <Card title={L('طلب شراء جديد', 'New purchase request')}>
          <ApiForm
            endpoint="/api/v1/admin/purchasing/requests"
            successHref="/admin/purchasing/requests"
            submitLabel={L('حفظ كمسودة', 'Save as draft')}
            busyLabel={L('جارٍ الحفظ…', 'Saving…')}
            successMessage={L('تم حفظ الطلب كمسودة.', 'Saved as draft.')}
            fields={[
              { name: 'note', label: L('ملاحظة', 'Note') },
              { name: 'linesText', label: L('سطر لكل صنف: SKU, الكمية', 'One line per SKU: SKU, quantity'), type: 'textarea', required: true, dir: 'ltr' },
            ]}
          />
        </Card>
      )}
    </div>
  );
}
