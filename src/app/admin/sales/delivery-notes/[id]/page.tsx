import Link from 'next/link';
import { PageHeader, Card, Badge } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getDeliveryNote } from '@/modules/sales/delivery-notes';
import { DeliveryNoteCancel } from '../../_components/DeliveryNoteCancel';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

type Recipient = { recipientName?: string; recipientPhone?: string; details?: string };

export default async function DeliveryNoteDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_VIEW, `/admin/sales/delivery-notes/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد إشعار بهذا المعرّف.', 'No delivery note with this identifier.')} />;
  let d;
  try {
    d = await getDeliveryNote(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد إشعار بهذا المعرّف.', 'No delivery note with this identifier.')} />;
    throw e;
  }
  const r = (d.recipient ?? {}) as Recipient;
  const canManage = user.permissions.has(PERMISSIONS.DELIVERY_NOTE_MANAGE);
  return (
    <div className="ops">
      <PageHeader
        title={`${L('إشعار تسليم', 'Delivery note')} ${d.deliveryNoteNumber}`}
        subtitle={`${L('الطلب', 'Order')} ${d.order.orderNumber}`}
        actions={
          <>
            <Link className="btn" href="/admin/sales/delivery-notes">{L('العودة', 'Back')}</Link>
            <Link className="btn btn-primary" href={`/admin/sales/delivery-notes/${d.id}/print?lang=${locale === 'ar' ? 'ar' : 'en'}`} target="_blank">{L('طباعة', 'Print')}</Link>
          </>
        }
      />
      <div className="ops-grid">
        <Card title={L('التفاصيل', 'Details')}>
          <dl className="ops-dl">
            <dt>{L('الحالة', 'Status')}</dt>
            <dd><Badge tone={d.status === 'ISSUED' ? 'ok' : 'neutral'}>{d.status === 'ISSUED' ? L('صادر', 'Issued') : L('ملغى', 'Cancelled')}</Badge></dd>
            <dt>{L('شركة التوصيل', 'Courier')}</dt>
            <dd>{d.courierName ?? '—'}</dd>
            <dt>{L('ملاحظة', 'Note')}</dt>
            <dd>{d.note ?? '—'}</dd>
            <dt>{L('أُصدر', 'Issued')}</dt>
            <dd>{formatDateTime(d.issuedAt, locale)}</dd>
            <dt>{L('عدد النسخ المطبوعة', 'Printed copies')}</dt>
            <dd>{d.printCount}</dd>
            {d.cancelledAt && (<><dt>{L('أُلغي', 'Cancelled')}</dt><dd>{formatDateTime(d.cancelledAt, locale)} — {d.cancelReason}</dd></>)}
          </dl>
        </Card>
        <Card title={L('المستلم', 'Recipient')}>
          <dl className="ops-dl">
            <dt>{L('الاسم', 'Name')}</dt>
            <dd>{r.recipientName ?? '—'}</dd>
            <dt>{L('الهاتف', 'Phone')}</dt>
            <dd className="code">{r.recipientPhone ?? '—'}</dd>
            <dt>{L('العنوان', 'Address')}</dt>
            <dd>{r.details ?? '—'}</dd>
          </dl>
        </Card>
      </div>
      <Card title={L('البنود (بدون أسعار)', 'Lines (no prices)')}>
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرمز', 'SKU')}</th>
                <th>{L('الصنف', 'Item')}</th>
                <th className="num">{L('الكمية', 'Qty')}</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.sku}>
                  <td className="code">{l.sku}</td>
                  <td>{l.title}</td>
                  <td className="num">{l.qty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {canManage && d.status === 'ISSUED' && (
        <Card title={L('إلغاء الإشعار', 'Cancel note')}>
          <DeliveryNoteCancel noteId={d.id} locale={locale} />
        </Card>
      )}
    </div>
  );
}
