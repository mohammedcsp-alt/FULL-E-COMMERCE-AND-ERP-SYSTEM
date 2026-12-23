import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getCurrentUser } from '@/lib/session';
import { getOrderRemaining } from '@/modules/sales/delivery-notes';
import { DeliveryNoteDraftForm } from '../../_components/DeliveryNoteDraftForm';
import '../../../css/quotations.css';

export const dynamic = 'force-dynamic';

/** New delivery notification. With ?orderId the remaining quantities of that issued sales order are pre-filled. */
export default async function NewDeliveryNote({ searchParams }: { searchParams: Promise<{ orderId?: string }> }) {
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_MANAGE, '/admin/sales/delivery-notes/new');
  if (!g.ok) return g.node;
  const sp = await searchParams;
  const orderId = sp.orderId && isUuid(sp.orderId) ? sp.orderId : null;
  const user = await getCurrentUser();
  const data = orderId && user ? await getOrderRemaining(user, orderId) : null;
  return (
    <div className="qt-page">
      <div className="qt-page-head"><h1 style={{ margin: 0 }}>{g.L('إشعار تسليم جديد', 'New delivery notification')}</h1></div>
      <DeliveryNoteDraftForm
        key={orderId ?? 'none'}
        locale={g.locale}
        mode="create"
        order={data ? { id: data.order.id, orderNumber: data.order.orderNumber, eligible: data.order.eligible, salesChannel: data.order.salesChannel, customerName: data.order.customerName, customerPhone: data.order.customerPhone, invoiceNumber: data.order.invoiceNumber } : null}
        remaining={data ? data.lines : []}
      />
    </div>
  );
}
