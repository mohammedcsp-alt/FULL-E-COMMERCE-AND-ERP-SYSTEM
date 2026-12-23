import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getCurrentUser } from '@/lib/session';
import { getDeliveryNote, STATUS_LABELS } from '@/modules/sales/delivery-notes';
import { DeliveryNoteActions } from '../../_components/DeliveryNoteActions';
import '../../../css/quotations.css';

export const dynamic = 'force-dynamic';

/** Delivery notification detail: references, quantities, status history, stage actions, print and export. */
export default async function DeliveryNoteDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_VIEW, `/admin/sales/delivery-notes/${id}`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) notFound();
  const user = await getCurrentUser();
  if (!user) notFound();
  const d = await getDeliveryNote(user, id);
  const { L, locale } = g;
  const label = STATUS_LABELS[d.status];
  const addr = d.recipient as { governorate?: string; area?: string; details?: string };
  const canManage = user.permissions.has(PERMISSIONS.DELIVERY_NOTE_MANAGE);
  return (
    <div className="qt-page" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <div className="qt-page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h1 style={{ margin: 0 }}>{L('إشعار التسليم', 'Delivery notification')} <span dir="ltr">{d.deliveryNoteNumber}</span></h1>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Link className="btn" href="/admin/sales/delivery-notes">{L('رجوع', 'Back')}</Link>
          <a className="btn" href={`/admin/sales/delivery-notes/${id}/print?lang=${locale}`} target="_blank" rel="noreferrer">{L('طباعة', 'Print')}</a>
          <a className="btn" href={`/api/v1/sales/delivery-notes/export?ids=${id}&format=pdf&lang=${locale}`}>PDF</a>
          <a className="btn" href={`/api/v1/sales/delivery-notes/export?ids=${id}&format=xlsx&lang=${locale}`}>Excel</a>
        </div>
      </div>

      <div className="qt-info-card" style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div><div className="qt-sub">{L('الحالة', 'Status')}</div><strong>{L(label.ar, label.en)}</strong></div>
        <div><div className="qt-sub">{L('أمر البيع', 'Sales order')}</div><Link href={`/admin/sales/orders/${d.order.id}`} dir="ltr">{d.order.orderNumber}</Link></div>
        <div><div className="qt-sub">{L('الفاتورة', 'Invoice')}</div><span dir="ltr">{d.invoice?.invoiceNumber ?? L('لم تصدر بعد', 'Not issued yet')}</span></div>
        <div><div className="qt-sub">{L('العميل', 'Customer')}</div>{d.order.customerName ?? '—'} <span dir="ltr">{d.order.customerPhone}</span></div>
        <div><div className="qt-sub">{L('المخزن', 'Warehouse')}</div>{L('المخزن الرئيسي', 'Main warehouse')}</div>
        <div><div className="qt-sub">{L('تاريخ الإصدار', 'Issue date')}</div>{d.issueDate ? new Date(d.issueDate).toISOString().slice(0, 10) : '—'}</div>
        <div><div className="qt-sub">{L('تاريخ التسليم', 'Delivery date')}</div>{d.deliveryDate ? new Date(d.deliveryDate).toISOString().slice(0, 10) : '—'}</div>
        <div><div className="qt-sub">{L('سجل الطباعة', 'Prints')}</div>{d.printCount}</div>
        <div><div className="qt-sub">{L('سير الطلب', 'Fulfilment job')}</div>{d.fulfillment ? <span dir="ltr">{d.fulfillment.documentNo} · {d.fulfillment.status}</span> : '—'}</div>
      </div>
      <p className="qt-sub">{L('العنوان', 'Address')}: {[addr?.governorate, addr?.area, addr?.details].filter(Boolean).join(' - ') || '—'}</p>
      {d.note && <p><strong>{L('تعليمات / ملاحظات', 'Instructions / notes')}:</strong> {d.note}</p>}
      {d.cancelReason && <div className="qt-banner qt-danger">{L('سبب الإلغاء', 'Cancellation reason')}: {d.cancelReason}</div>}

      <div className="qt-section-title"><strong>{L('المنتجات', 'Products')}</strong></div>
      <div className="qt-table-wrap" style={{ overflow: 'auto' }}>
        <table className="qt-table">
          <thead><tr><th>#</th><th>SKU</th><th>{L('المنتج', 'Product')}</th><th className="num">{L('المطلوب بالطلب', 'Ordered')}</th><th className="num">{L('المطلوب بالإشعار', 'Requested')}</th><th className="num">{L('المجهّز', 'Prepared')}</th><th className="num">{L('المعدود', 'Counted')}</th><th className="num">{L('المتبقي للتسليم', 'Pending')}</th><th>{L('ملاحظة', 'Note')}</th></tr></thead>
          <tbody>
            {d.rows.length === 0 && d.lines.map((l, i) => <tr key={i}><td>{i + 1}</td><td dir="ltr">{l.sku}</td><td>{l.title}</td><td /><td className="num">{l.qty}</td><td /><td className="num">{l.qty}</td><td /><td /></tr>)}
            {d.rows.map((r, i) => (
              <tr key={r.id}>
                <td>{i + 1}</td><td dir="ltr">{r.sku}</td><td>{r.title}</td>
                <td className="num">{r.orderedQty}</td><td className="num">{r.requestedQty}</td>
                <td className="num">{r.preparedQty ?? '—'}</td><td className="num">{r.countedQty ?? '—'}</td>
                <td className="num">{r.pendingQty}</td><td>{r.lineNote ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="qt-section-title"><strong>{L('الإجراءات', 'Actions')}</strong></div>
      {canManage
        ? <DeliveryNoteActions locale={locale} id={id} status={d.status} archived={d.archivedAt !== null} rows={d.rows.map((r) => ({ id: r.id, sku: r.sku, title: r.title, requestedQty: r.requestedQty, preparedQty: r.preparedQty, countedQty: r.countedQty, reservedQty: r.reservedQty, lineNote: r.lineNote }))} assignee={d.assignedTo?.phone ?? null} />
        : <p className="qt-sub">{L('لا تملك صلاحية تعديل هذا الإشعار.', 'You do not have permission to change this notification.')}</p>}

      <div className="qt-section-title"><strong>{L('سجل الحالة', 'Status history')}</strong></div>
      <ul style={{ display: 'grid', gap: 6, listStyle: 'none', padding: 0 }}>
        {d.events.map((e, i) => (
          <li key={i} className="qt-sub">
            <span dir="ltr">{new Date(e.occurredAt).toISOString().replace('T', ' ').slice(0, 16)}</span> · {e.fromStatus ? `${STATUS_LABELS[e.fromStatus].en} → ` : ''}{STATUS_LABELS[e.toStatus].en}
            {e.actorPhone && <> · <span dir="ltr">{e.actorPhone}</span></>}
            {e.reason && <> · {e.reason}</>}
          </li>
        ))}
      </ul>
      <p className="qt-sub">{L('منشئ الإشعار', 'Created by')}: <span dir="ltr">{d.createdBy ?? '—'}</span> · {L('صادر بواسطة', 'Issued by')}: <span dir="ltr">{d.issuedBy ?? '—'}</span></p>
    </div>
  );
}
