import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { PageHeader, Badge, Card } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { formatDateTime } from '@/lib/time';
import { getPurchaseOrder } from '@/modules/purchasing/orders';
import { LANDED_EXPENSE_TYPES_UI } from '@/modules/purchasing/ui-constants';
import { gatePage, isUuid, NotFoundCard } from '../../../_lib/gate';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function PurchaseOrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/orders');
  if (!g.ok) return g.node;
  const { L, user, locale } = g;
  const { id } = await params;
  if (!isUuid(id)) return <NotFoundCard message={L('أمر الشراء غير موجود.', 'Purchase order not found.')} />;
  const po = await getPurchaseOrder(user, id).catch(() => null);
  if (!po) notFound();
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  const canApprove = user.permissions.has(PERMISSIONS.PURCHASE_APPROVE);
  const base = `/api/v1/admin/purchasing/orders/${po.id}`;
  const hasReceipts = po.receipts.length > 0;
  const back = `/admin/purchasing/orders/${po.id}`;
  const actionable = po.status === 'APPROVED' || po.status === 'PARTIALLY_RECEIVED';

  return (
    <div className="ops">
      <PageHeader title={po.poNumber} subtitle={`${po.supplier.nameEn} · ${po.currency} · 1 ${po.currency} = ${po.fxRateToIqd.toString()} IQD`} />
      <p>
        <Badge tone={po.status === 'RECEIVED' || po.status === 'APPROVED' ? 'ok' : po.status === 'CANCELLED' ? 'danger' : 'neutral'}>{po.status}</Badge>{' '}
        <span className="muted">{formatDateTime(po.orderDate, locale)}</span>
        {po.approvedAt && <span className="muted"> · {L('اعتُمد', 'Approved')} {formatDateTime(po.approvedAt, locale)}</span>}
        {po.supplierInvoices.length > 0 && <span> · {po.supplierInvoices.map((s) => s.supplierInvoiceNo).join(', ')}</span>}
      </p>

      <table className="adm-table">
        <thead>
          <tr>
            <th>#</th>
            <th>SKU</th>
            <th>{L('المطلوب', 'Ordered')}</th>
            <th>{L('المستلم', 'Received')}</th>
            <th>{L('المرفوض', 'Rejected')}</th>
            <th>{L('التالف', 'Damaged')}</th>
            <th>{L('سعر الوحدة', 'Unit cost')}</th>
            <th>{L('الخصم', 'Discount')}</th>
          </tr>
        </thead>
        <tbody>
          {po.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.lineNo}</td>
              <td className="code">{l.sku.sku}</td>
              <td>{l.qtyOrdered}</td>
              <td>{l.qtyReceived}</td>
              <td>{l.qtyRejected}</td>
              <td>{l.qtyDamaged}</td>
              <td>{l.unitCost.toString()}</td>
              <td>{l.discount.toString()}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {po.expenses.length > 0 && (
        <Card title={L('المصروفات المضافة للتكلفة', 'Landed-cost expenses')}>
          <ul>
            {po.expenses.map((e) => (
              <li key={e.id}>{e.type} · {e.amountForeign.toString()} {e.currency} = {e.amountIqd.toString()} IQD · {e.allocation}</li>
            ))}
          </ul>
        </Card>
      )}

      {po.receipts.length > 0 && (
        <Card title={L('إيصالات الاستلام', 'Goods receipts')}>
          <ul>
            {po.receipts.map((r) => (
              <li key={r.id}><span className="code">{r.grNumber}</span> · {formatDateTime(r.receivedAt, locale)} · {r.lines.reduce((s, l) => s + l.qtyAccepted, 0)} {L('مقبول', 'accepted')}</li>
            ))}
          </ul>
        </Card>
      )}

      {canManage && po.status === 'DRAFT' && (
        <Card title={L('إرسال للاعتماد', 'Submit for approval')}>
          <ApiForm endpoint={`${base}/submit`} successHref={back} submitLabel={L('إرسال', 'Submit')} busyLabel={L('جارٍ الإرسال…', 'Submitting…')} successMessage={L('تم الإرسال.', 'Submitted.')} fields={[]} />
        </Card>
      )}

      {canApprove && po.status === 'PENDING_APPROVAL' && (
        <Card title={L('قرار الاعتماد (مستخدم آخر غير المُنشئ)', 'Approval decision (a user other than the creator)')}>
          <ApiForm endpoint={`${base}/decide`} extra={{ approve: true }} successHref={back} submitLabel={L('اعتماد', 'Approve')} busyLabel={L('جارٍ الاعتماد…', 'Approving…')} successMessage={L('تم الاعتماد.', 'Approved.')} fields={[{ name: 'reason', label: L('السبب', 'Reason'), required: true }]} />
          <ApiForm endpoint={`${base}/decide`} extra={{ approve: false }} successHref={back} submitLabel={L('رفض وإعادة للمسودة', 'Reject and return to draft')} busyLabel={L('جارٍ الرفض…', 'Rejecting…')} successMessage={L('تم الرفض.', 'Rejected.')} fields={[{ name: 'reason', label: L('السبب', 'Reason'), required: true }]} />
        </Card>
      )}

      {canManage && actionable && (
        <Card title={L('استلام البضاعة', 'Receive goods')}>
          <ApiForm
            endpoint={`${base}/receipts`}
            extra={{ idempotencyKey: randomUUID() }}
            successHref={back}
            submitLabel={L('تسجيل الاستلام', 'Post receipt')}
            busyLabel={L('جارٍ التسجيل…', 'Posting…')}
            successMessage={L('تم تسجيل الاستلام.', 'Receipt posted.')}
            fields={[{ name: 'text', label: L('سطر لكل بند: رقم البند, المستلم, المرفوض, التالف', 'One line per line: line no, received, rejected, damaged'), type: 'textarea', required: true, dir: 'ltr' }]}
          />
        </Card>
      )}

      {canManage && hasReceipts && (po.status === 'RECEIVED' || po.status === 'PARTIALLY_RECEIVED') && (
        <Card title={L('إرجاع بضاعة إلى المورد', 'Return goods to supplier')}>
          <p className="muted">{L('الوحدات المقبولة فقط يمكن إرجاعها. يحتاج الإرجاع إلى اعتماد مستخدم آخر، ولا يتغير المخزون قبله.', 'Only accepted units can be returned. Approval by another user is required; stock does not change before that.')}</p>
          <ApiForm
            endpoint={`${base}/returns`}
            successHref={back}
            submitLabel={L('إرسال للاعتماد', 'Send for approval')}
            busyLabel={L('جارٍ الإرسال…', 'Sending…')}
            successMessage={L('أُرسل المرتجع للاعتماد.', 'Return sent for approval.')}
            fields={[
              { name: 'reason', label: L('السبب', 'Reason'), required: true },
              { name: 'linesText', label: L('سطر لكل بند: رقم البند في أمر الشراء, الكمية', 'One line per line: PO line no, quantity'), type: 'textarea', required: true, dir: 'ltr' },
            ]}
          />
        </Card>
      )}

      {canManage && !hasReceipts && ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(po.status) && (
        <Card title={L('إضافة مصروف للتكلفة', 'Add landed-cost expense')}>
          <ApiForm
            endpoint={`${base}/expenses`}
            successHref={back}
            submitLabel={L('إضافة', 'Add')}
            busyLabel={L('جارٍ الإضافة…', 'Adding…')}
            successMessage={L('تمت الإضافة.', 'Added.')}
            fields={[
              { name: 'type', label: L('النوع', 'Type'), type: 'select', required: true, options: LANDED_EXPENSE_TYPES_UI.map((t) => ({ value: t, label: t })) },
              { name: 'currency', label: L('العملة', 'Currency'), type: 'select', required: true, options: po.currency === 'IQD' ? [{ value: 'IQD', label: 'IQD' }] : [{ value: po.currency, label: po.currency }, { value: 'IQD', label: 'IQD' }], defaultValue: po.currency },
              { name: 'amountForeign', label: L('المبلغ', 'Amount'), required: true, dir: 'ltr' },
              { name: 'rateToIqd', label: L('سعر الصرف إلى الدينار', 'Rate to IQD'), required: true, defaultValue: po.fxRateToIqd.toString(), dir: 'ltr' },
              { name: 'allocation', label: L('طريقة التوزيع', 'Allocation'), type: 'select', required: true, options: [{ value: 'ITEM_VALUE', label: L('حسب القيمة', 'By value') }, { value: 'QUANTITY', label: L('حسب الكمية', 'By quantity') }, { value: 'WEIGHT', label: L('حسب الوزن', 'By weight') }], defaultValue: 'ITEM_VALUE' },
              { name: 'description', label: L('وصف', 'Description') },
            ]}
          />
        </Card>
      )}

      {canManage && (po.status === 'DRAFT' || po.status === 'PENDING_APPROVAL' || po.status === 'APPROVED') && !hasReceipts && (
        <Card title={L('إلغاء أمر الشراء', 'Cancel purchase order')}>
          <ApiForm endpoint={`${base}/cancel`} successHref={back} submitLabel={L('إلغاء الأمر', 'Cancel order')} busyLabel={L('جارٍ الإلغاء…', 'Cancelling…')} successMessage={L('تم الإلغاء.', 'Cancelled.')} fields={[{ name: 'reason', label: L('سبب الإلغاء', 'Cancellation reason'), required: true }]} />
        </Card>
      )}

      <p><Link href="/admin/purchasing/orders">{L('العودة إلى القائمة', 'Back to list')}</Link></p>
    </div>
  );
}
