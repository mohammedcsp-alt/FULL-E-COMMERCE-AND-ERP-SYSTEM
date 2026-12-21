import { notFound } from 'next/navigation';
import { PageHeader, Badge, Card } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { getPurchaseRequest } from '@/modules/purchasing/requests';
import { gatePage, isUuid, NotFoundCard } from '../../../_lib/gate';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function PurchaseRequestDetail({ params }: { params: Promise<{ id: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/requests');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const { id } = await params;
  if (!isUuid(id)) return <NotFoundCard message={L('طلب الشراء غير موجود.', 'Purchase request not found.')} />;
  const pr = await getPurchaseRequest(user, id).catch(() => null);
  if (!pr) notFound();
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  const base = `/api/v1/admin/purchasing/requests/${pr.id}`;
  const back = `/admin/purchasing/requests/${pr.id}`;
  return (
    <div className="ops">
      <PageHeader title={pr.code} subtitle={pr.note ?? undefined} />
      <p><Badge tone={pr.status === 'APPROVED' || pr.status === 'CONVERTED' ? 'ok' : pr.status === 'CANCELLED' ? 'danger' : 'neutral'}>{pr.status}</Badge>
        {pr.rfqs.length > 0 && <span> · {pr.rfqs.map((r) => <a key={r.id} href={`/admin/purchasing/rfqs/${r.id}`}>{r.code}</a>)}</span>}
      </p>
      <table className="adm-table">
        <thead><tr><th>#</th><th>SKU</th><th>{L('الكمية', 'Qty')}</th><th>{L('ملاحظة', 'Note')}</th></tr></thead>
        <tbody>{pr.lines.map((l) => <tr key={l.id}><td>{l.lineNo}</td><td className="code">{l.sku.sku}</td><td>{l.qty}</td><td>{l.note ?? ''}</td></tr>)}</tbody>
      </table>
      {canManage && pr.status === 'DRAFT' && (
        <Card title={L('إرسال للاعتماد', 'Submit for approval')}>
          <ApiForm endpoint={`${base}/submit`} successHref={back} submitLabel={L('إرسال', 'Submit')} busyLabel={L('جارٍ الإرسال…', 'Submitting…')} successMessage={L('أُرسل للاعتماد.', 'Sent for approval.')} fields={[]} />
        </Card>
      )}
      {canManage && pr.status === 'PENDING_APPROVAL' && (
        <p className="muted">{L('الطلب بانتظار قرار مستخدم آخر من صفحة الاعتمادات.', 'Waiting for another user to decide in the approvals queue.')} <a href="/admin/sales/approvals">{L('الاعتمادات', 'Approvals')}</a></p>
      )}
      {canManage && pr.status === 'APPROVED' && (
        <Card title={L('تحويل إلى طلب عروض أسعار', 'Convert to RFQ')}>
          <ApiForm
            endpoint={`${base}/convert`}
            successHref={back}
            submitLabel={L('إنشاء طلب عروض الأسعار', 'Create RFQ')}
            busyLabel={L('جارٍ الإنشاء…', 'Creating…')}
            successMessage={L('تم إنشاء طلب عروض الأسعار.', 'RFQ created.')}
            fields={[
              { name: 'supplierIdsText', label: L('معرّفات الموردين المدعوين (مفصولة بفواصل)', 'Invited supplier IDs (comma separated)'), type: 'textarea', required: true, dir: 'ltr' },
              { name: 'dueDate', label: L('آخر موعد للرد (اختياري)', 'Response due (optional)'), type: 'datetime-local' },
            ]}
          />
        </Card>
      )}
      {canManage && (pr.status === 'DRAFT' || pr.status === 'APPROVED') && (
        <Card title={L('إلغاء الطلب', 'Cancel request')}>
          <ApiForm endpoint={`${base}/cancel`} successHref={back} submitLabel={L('إلغاء', 'Cancel')} busyLabel={L('جارٍ الإلغاء…', 'Cancelling…')} successMessage={L('أُلغي الطلب.', 'Request cancelled.')} fields={[{ name: 'reason', label: L('السبب', 'Reason'), required: true }]} />
        </Card>
      )}
    </div>
  );
}
