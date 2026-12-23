import { notFound, redirect } from 'next/navigation';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getCurrentUser } from '@/lib/session';
import { getDeliveryNote, getOrderRemaining } from '@/modules/sales/delivery-notes';
import { DeliveryNoteDraftForm } from '../../../_components/DeliveryNoteDraftForm';
import '../../../../css/quotations.css';

export const dynamic = 'force-dynamic';

/** Edits a draft. Other statuses are changed through the workflow actions on the detail page. */
export default async function EditDeliveryNote({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_MANAGE, `/admin/sales/delivery-notes/${id}/edit`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) notFound();
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const d = await getDeliveryNote(user, id);
  if (d.status !== 'DRAFT') redirect(`/admin/sales/delivery-notes/${id}`);
  const data = await getOrderRemaining(user, d.order.id, id);
  const initialQty: Record<string, { requestedQty: number; lineNote: string | null }> = {};
  for (const r of d.rows) initialQty[r.orderItemId] = { requestedQty: r.requestedQty, lineNote: r.lineNote };
  return (
    <div className="qt-page">
      <div className="qt-page-head"><h1 style={{ margin: 0 }}>{g.L('تعديل إشعار التسليم', 'Edit delivery notification')} <span dir="ltr">{d.deliveryNoteNumber}</span></h1></div>
      <DeliveryNoteDraftForm
        locale={g.locale}
        mode="edit"
        id={id}
        order={{ id: data.order.id, orderNumber: data.order.orderNumber, eligible: data.order.eligible, salesChannel: data.order.salesChannel, customerName: data.order.customerName, customerPhone: data.order.customerPhone, invoiceNumber: data.order.invoiceNumber }}
        remaining={data.lines}
        initialQty={initialQty}
        initialDeliveryDate={d.deliveryDate ? new Date(d.deliveryDate).toISOString().slice(0, 10) : null}
        initialNote={d.note}
      />
    </div>
  );
}
