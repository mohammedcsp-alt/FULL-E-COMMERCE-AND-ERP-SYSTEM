import { PageHeader, Card, EmptyState, Pagination } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '../../_lib/gate';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';
const PAGE_SIZE = 25;

export default async function RfqsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/rfqs');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const page = Math.max(1, Number((await searchParams).page ?? 1) || 1);
  const [rows, total, suppliers] = await Promise.all([
    db.rfq.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { _count: { select: { lines: true, invitees: true } } } }),
    db.rfq.count(),
    db.supplier.findMany({ where: { status: 'ACTIVE' }, orderBy: { nameEn: 'asc' }, take: 200, select: { id: true, supplierNumber: true, nameEn: true } }),
  ]);
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  return (
    <div className="ops">
      <PageHeader title={L('طلبات عروض الأسعار', 'Requests for quotation')} subtitle={L('أرسل الطلب إلى الموردين، سجّل عروضهم، ثم اختر عرضاً واحداً لإنشاء أمر شراء مسودة.', 'Send to suppliers, record their quotes, then award one to create a draft purchase order.')} />
      {rows.length === 0 ? (
        <EmptyState>{L('لا توجد طلبات عروض أسعار بعد.', 'No RFQs yet.')}</EmptyState>
      ) : (
        <table className="adm-table">
          <thead><tr><th>{L('الرقم', 'Code')}</th><th>{L('الحالة', 'Status')}</th><th>{L('البنود', 'Lines')}</th><th>{L('الموردون', 'Suppliers')}</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="code">{r.code}</td>
                <td>{r.status}</td>
                <td>{r._count.lines}</td>
                <td>{r._count.invitees}</td>
                <td><a href={`/admin/purchasing/rfqs/${r.id}`}>{L('فتح', 'Open')}</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/purchasing/rfqs" params={{}} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
      {canManage && (
        <Card title={L('طلب عروض أسعار جديد', 'New RFQ')}>
          <p className="muted">{L('الموردون النشطون:', 'Active suppliers:')} {suppliers.map((s) => `${s.supplierNumber} ${s.nameEn}: ${s.id}`).join(' · ') || '—'}</p>
          <ApiForm
            endpoint="/api/v1/admin/purchasing/rfqs"
            successHref="/admin/purchasing/rfqs"
            submitLabel={L('إنشاء', 'Create')}
            busyLabel={L('جارٍ الإنشاء…', 'Creating…')}
            successMessage={L('تم إنشاء طلب عروض الأسعار.', 'RFQ created.')}
            fields={[
              { name: 'supplierIdsText', label: L('معرّفات الموردين (مفصولة بفواصل)', 'Supplier IDs (comma separated)'), type: 'textarea', required: true, dir: 'ltr' },
              { name: 'linesText', label: L('سطر لكل صنف: SKU, الكمية', 'One line per SKU: SKU, quantity'), type: 'textarea', required: true, dir: 'ltr' },
              { name: 'note', label: L('ملاحظة', 'Note') },
              { name: 'dueDate', label: L('آخر موعد للرد (اختياري)', 'Response due (optional)'), type: 'datetime-local' },
            ]}
          />
        </Card>
      )}
    </div>
  );
}
