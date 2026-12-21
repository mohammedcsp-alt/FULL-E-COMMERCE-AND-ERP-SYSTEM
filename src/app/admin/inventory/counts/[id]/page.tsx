import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader, Badge, Card } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { getStockCount } from '@/modules/inventory/counts';
import { gatePage, isUuid, NotFoundCard } from '../../../_lib/gate';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function StockCountDetail({ params }: { params: Promise<{ id: string }> }) {
  const g = await gatePage(PERMISSIONS.INVENTORY_VIEW, '/admin/inventory/counts');
  if (!g.ok) return g.node;
  const { L, user, locale } = g;
  const { id } = await params;
  if (!isUuid(id)) return <NotFoundCard message={L('الجلسة غير موجودة.', 'Count session not found.')} />;
  const count = await getStockCount(id);
  if (!count) notFound();
  const open = count.status === 'OPEN';
  const canCount = user.permissions.has(PERMISSIONS.INVENTORY_COUNT);
  const canManage = user.permissions.has(PERMISSIONS.INVENTORY_COUNT_MANAGE);
  const base = `/api/v1/admin/inventory/counts/${count.id}`;

  return (
    <div className="ops ops-inventory">
      <PageHeader
        title={`${count.code}`}
        subtitle={L('الفروقات تُطبَّق على المخزون فقط بعد موافقة مدقق آخر.', 'Variances change stock only after another approver accepts them.')}
      />
      <p>
        <Badge tone={open ? 'warn' : 'neutral'}>{open ? L('مفتوح', 'Open') : L('مغلق', 'Closed')}</Badge>{' '}
        <span className="muted">{L('فُتح', 'Opened')} {formatDateTime(count.openedAt, locale)}</span>
        {count.closedAt && <span className="muted"> · {L('أُغلق', 'Closed')} {formatDateTime(count.closedAt, locale)}</span>}
        {count.approvalRequestId && (
          <span> · <Link href="/admin/sales/approvals">{L('طلب الموافقة على الفروقات', 'Variance approval request')}</Link></span>
        )}
      </p>

      <table className="adm-table">
        <thead>
          <tr>
            <th>SKU</th>
            <th>{L('المنتج', 'Product')}</th>
            <th>{L('المتوقع', 'Expected')}</th>
            <th>{L('المعدود', 'Counted')}</th>
            <th>{L('الفرق', 'Variance')}</th>
            <th>{L('الحالة', 'Status')}</th>
          </tr>
        </thead>
        <tbody>
          {count.lines.map((l) => (
            <tr key={l.id}>
              <td className="code">{l.sku.sku}</td>
              <td>{l.sku.nameEn}</td>
              <td>{l.expectedQty}</td>
              <td>{l.countedQty ?? '—'}</td>
              <td>{l.countedQty === null ? '—' : l.countedQty - l.expectedQty}</td>
              <td>{l.adjustedAt ? L('مُعدَّل', 'Adjusted') : l.countedQty === null ? L('بانتظار العد', 'Awaiting count') : L('معدود', 'Counted')}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {open && canCount && (
        <Card title={L('تسجيل الكميات المعدودة', 'Record counted quantities')}>
          <ApiForm
            endpoint={`${base}/record`}
            successHref={`/admin/inventory/counts/${count.id}`}
            submitLabel={L('حفظ العدّ', 'Save count')}
            busyLabel={L('جارٍ الحفظ…', 'Saving…')}
            successMessage={L('تم تسجيل العدّ.', 'Count saved.')}
            fields={[{ name: 'text', label: L('سطر لكل صنف: رمز SKU,الكمية', 'One line per SKU: SKU,quantity'), type: 'textarea', required: true, dir: 'ltr' }]}
          />
        </Card>
      )}

      {open && canManage && (
        <Card title={L('إغلاق الجلسة', 'Close session')}>
          <p className="muted">{L('يجب عدّ كل الأسطر قبل الإغلاق. أي فرق يُرسل للموافقة.', 'Every line must be counted first. Any variance is sent for approval.')}</p>
          <ApiForm
            endpoint={`${base}/close`}
            successHref={`/admin/inventory/counts/${count.id}`}
            submitLabel={L('إغلاق وإرسال الفروقات', 'Close and submit variances')}
            busyLabel={L('جارٍ الإغلاق…', 'Closing…')}
            successMessage={L('تم إغلاق الجلسة.', 'Session closed.')}
            fields={[]}
          />
        </Card>
      )}
    </div>
  );
}
