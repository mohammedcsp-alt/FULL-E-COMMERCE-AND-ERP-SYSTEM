import Link from 'next/link';
import { PageHeader, Card, Badge } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getPayment } from '@/modules/sales/payments';
import { PaymentReversalForm } from '../../_components/PaymentReversalForm';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function PaymentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.PAYMENT_VIEW, `/admin/sales/payments/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا توجد دفعة بهذا المعرّف.', 'No payment with this identifier.')} />;
  let p;
  try {
    p = await getPayment(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا توجد دفعة بهذا المعرّف.', 'No payment with this identifier.')} />;
    throw e;
  }
  const canReverse = user.permissions.has(PERMISSIONS.PAYMENT_RECORD) && p.status === 'RECORDED';
  return (
    <div className="ops">
      <PageHeader title={`${L('دفعة', 'Payment')} ${p.paymentNumber}`} subtitle={`${L('الطلب', 'Order')} ${p.order.orderNumber}`} actions={<Link className="btn" href="/admin/sales/payments">{L('العودة', 'Back')}</Link>} />
      <div className="ops-grid">
        <Card title={L('التفاصيل', 'Details')}>
          <dl className="ops-dl">
            <dt>{L('الحالة', 'Status')}</dt>
            <dd><Badge tone={p.status === 'RECORDED' ? 'ok' : 'warn'}>{p.status.replace(/_/g, ' ')}</Badge></dd>
            <dt>{L('الطريقة', 'Method')}</dt>
            <dd>{p.method === 'CASH' ? L('نقداً', 'Cash') : L('حوالة بنكية', 'Bank transfer')}</dd>
            <dt>{L('المرجع', 'Reference')}</dt>
            <dd className="code">{p.bankReference ?? '—'}</dd>
            <dt>{L('المبلغ', 'Amount')}</dt>
            <dd>{p.amount} IQD</dd>
            <dt>{L('استُلمت', 'Received')}</dt>
            <dd>{formatDateTime(p.receivedAt, locale)}</dd>
            <dt>{L('التخصيص', 'Allocated to')}</dt>
            <dd>{p.allocations.length ? p.allocations.map((a) => `${a.invoiceNumber}: ${a.amount}`).join(' · ') : L('غير مخصّصة (رصيد للعميل)', 'Unallocated (customer credit)')}</dd>
          </dl>
        </Card>
        <Card title={L('عكس الدفعة', 'Reverse payment')}>
          {canReverse ? (
            <PaymentReversalForm paymentId={p.id} locale={locale} />
          ) : (
            <p className="field-help">{p.status === 'REVERSAL_PENDING' ? L('طلب العكس بانتظار اعتماد شخص ثانٍ.', 'Reversal is awaiting a second person’s approval.') : p.status === 'REVERSED' ? L('الدفعة معكوسة.', 'This payment has been reversed.') : L('لا يمكن طلب العكس.', 'Reversal not available.')}</p>
          )}
        </Card>
      </div>
    </div>
  );
}
