import Link from 'next/link';
import { PageHeader, Card, EmptyState } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { orderBalance } from '@/modules/sales/payments';
import { PaymentForm } from '../../_components/PaymentForm';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function NewPayment({ searchParams }: { searchParams: Promise<{ orderId?: string }> }) {
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.PAYMENT_RECORD, '/admin/sales/payments/new');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const orderId = sp.orderId ?? '';
  if (!isUuid(orderId)) return <NotFoundCard message={L('حدّد الطلب أولاً من صفحة الفاتورة.', 'Choose the order first from the invoice page.')} />;
  const bal = await orderBalance(orderId);
  if (!bal) return <NotFoundCard message={L('لا توجد فاتورة صادرة لهذا الطلب.', 'This order has no issued invoice.')} />;
  return (
    <div className="ops">
      <PageHeader title={L('تسجيل دفعة', 'Record payment')} subtitle={`${L('فاتورة', 'Invoice')} ${bal.invoice.invoiceNumber} · ${L('المتبقي', 'Open')} ${bal.open} IQD`} actions={<Link className="btn" href="/admin/sales/payments">{L('العودة', 'Back')}</Link>} />
      {bal.open === '0' ? (
        <EmptyState>{L('لا يوجد رصيد مفتوح على هذه الفاتورة.', 'No open balance on this invoice.')}</EmptyState>
      ) : (
        <Card title={L('الدفعة', 'Payment')}>
          <PaymentForm orderId={orderId} invoiceId={bal.invoice.id} openAmount={bal.open} locale={locale} />
        </Card>
      )}
    </div>
  );
}
