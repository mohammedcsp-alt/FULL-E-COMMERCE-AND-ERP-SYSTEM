import Link from 'next/link';
import { PageHeader, Card, EmptyState } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getDeliveryContext } from '@/modules/sales/delivery-notes';
import { DeliveryNoteForm } from '../../_components/DeliveryNoteForm';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function NewDeliveryNote({ searchParams }: { searchParams: Promise<{ orderId?: string }> }) {
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_MANAGE, '/admin/sales/delivery-notes/new');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const orderId = sp.orderId ?? '';
  if (!isUuid(orderId)) return <NotFoundCard message={L('حدّد الطلب أولاً من صفحة الفاتورة.', 'Choose the order first from the invoice page.')} />;
  let ctx;
  try {
    ctx = await getDeliveryContext(orderId);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد طلب بهذا المعرّف.', 'No order with this identifier.')} />;
    throw e;
  }
  return (
    <div className="ops">
      <PageHeader
        title={`${L('إشعار تسليم جديد', 'New delivery note')} · ${ctx.order.orderNumber}`}
        subtitle={L('الكميات لا تتجاوز ما هو مفوتر وغير مسلَّم بعد.', 'Quantities cannot exceed what is invoiced and not yet dispatched.')}
        actions={<Link className="btn" href="/admin/sales/delivery-notes">{L('العودة', 'Back')}</Link>}
      />
      {!ctx.invoice || ctx.lines.length === 0 ? (
        <EmptyState>{L('لا توجد فاتورة صادرة لهذا الطلب بعد.', 'This order has no issued invoice yet.')}</EmptyState>
      ) : ctx.order.status === 'CANCELLED' ? (
        <EmptyState>{L('الطلب ملغى ولا يمكن تسليمه.', 'This order is cancelled and cannot be dispatched.')}</EmptyState>
      ) : (
        <Card title={`${L('الفاتورة', 'Invoice')} ${ctx.invoice.invoiceNumber}`}>
          <DeliveryNoteForm orderId={ctx.order.id} lines={ctx.lines} locale={locale} />
        </Card>
      )}
    </div>
  );
}
