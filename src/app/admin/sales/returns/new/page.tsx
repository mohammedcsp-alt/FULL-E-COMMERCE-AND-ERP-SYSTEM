import Link from 'next/link';
import { PageHeader, Card, EmptyState } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { db } from '@/lib/db';
import { ReturnRequestForm } from '../../_components/ReturnRequestForm';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function NewReturn({ searchParams }: { searchParams: Promise<{ orderId?: string }> }) {
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.RETURN_MANAGE, '/admin/sales/returns/new');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const orderId = sp.orderId ?? '';
  if (!isUuid(orderId)) return <NotFoundCard message={L('حدّد الطلب أولاً من صفحة الفاتورة.', 'Choose the order first from the invoice page.')} />;
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true } });
  if (!order) return <NotFoundCard message={L('لا يوجد طلب بهذا المعرّف.', 'No order with this identifier.')} />;
  const invoice = await db.salesInvoice.findFirst({ where: { orderId, status: 'ISSUED' }, orderBy: { revision: 'desc' } });
  const lines = ((invoice?.lines as unknown as Array<{ sku: string; title: string; qty: number }>) ?? []);
  return (
    <div className="ops">
      <PageHeader
        title={`${L('طلب مرتجع', 'Return request')} · ${order.orderNumber}`}
        subtitle={L('الكمية لا تتجاوز ما هو مفوتر ولم يُرجَع بعد.', 'Quantities cannot exceed what was invoiced and not yet returned.')}
        actions={<Link className="btn" href="/admin/sales/returns">{L('العودة', 'Back')}</Link>}
      />
      {!invoice || lines.length === 0 ? (
        <EmptyState>{L('لا توجد فاتورة صادرة لهذا الطلب.', 'This order has no issued invoice.')}</EmptyState>
      ) : (
        <Card title={L('البنود', 'Lines')}>
          <ReturnRequestForm orderId={order.id} lines={lines.map((l) => ({ sku: l.sku, title: l.title, invoicedQty: l.qty }))} locale={locale} />
        </Card>
      )}
    </div>
  );
}
