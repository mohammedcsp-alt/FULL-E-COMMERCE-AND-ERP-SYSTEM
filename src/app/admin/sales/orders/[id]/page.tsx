import Link from 'next/link';
import { PageHeader, Money } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { db } from '@/lib/db';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getSalesOrder, SALES_CHANNELS } from '@/modules/sales/sales-orders';
import { SalesOrderDraftForm, type DraftInitial } from '../../_components/SalesOrderDraftForm';
import { SalesOrderActions } from '../../_components/SalesOrderActions';
import { CopyValue } from '../../_components/CopyValue';
import '../../../css/operations.css';
import '../../../css/quotations.css';

export const dynamic = 'force-dynamic';

const STATUS: Record<string, { ar: string; en: string; cls: string }> = {
  DRAFT: { ar: 'مسودة', en: 'Draft', cls: 'qt-status-draft' },
  SUBMITTED: { ar: 'صادر', en: 'Issued', cls: 'qt-status-sent' },
  ON_HOLD_LOCAL: { ar: 'معلّق', en: 'On hold', cls: 'qt-status-expired' },
  CANCELLATION_REQUESTED: { ar: 'طلب إلغاء', en: 'Cancellation requested', cls: 'qt-status-expired' },
  CANCELLED: { ar: 'ملغى', en: 'Cancelled', cls: 'qt-status-cancelled' },
};

export default async function SalesOrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.ORDER_VIEW, `/admin/sales/orders/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد أمر بيع بهذا المعرّف.', 'No sales order with this identifier.')} />;
  let o;
  try {
    o = await getSalesOrder(user, id, { availability: true });
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد أمر بيع بهذا المعرّف.', 'No sales order with this identifier.')} />;
    throw e;
  }
  const canManage = user.permissions.has(PERMISSIONS.ORDER_EDIT_ADMIN);
  const canDecide = user.permissions.has(PERMISSIONS.ORDER_CANCEL_APPROVE);
  const editable = o.status === 'DRAFT' && !o.archivedAt && canManage;
  const st = STATUS[o.status];
  const dtl = (d: Date | string | null) => (d ? formatDateTime(new Date(d), locale) : '—');
  const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');
  const addr = (o.addressSnapshot ?? {}) as { governorate?: string; area?: string; details?: string; recipientName?: string; recipientPhone?: string };
  const channelName = (code: string) => {
    const c = SALES_CHANNELS.find((x) => x.code === code);
    return c ? (locale === 'ar' ? c.ar : c.en) : code;
  };

  if (editable) {
    const customers = await db.user.findMany({
      where: { userType: 'CUSTOMER', status: 'ACTIVE' },
      orderBy: { phone: 'asc' },
      take: 300,
      select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } },
    });
    const initial: DraftInitial = {
      id: o.id,
      customerId: o.customerId,
      salesChannel: o.salesChannel,
      issueDate: day(o.issueDate) || new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10),
      deliveryDate: day(o.deliveryDate) || null,
      shippingRequested: o.shippingRequested,
      generalNote: o.generalNote,
      orderDiscount: o.orderDiscount.kind && o.orderDiscount.kind !== 'NONE' ? { kind: o.orderDiscount.kind as 'PERCENT' | 'AMOUNT', value: Number(o.orderDiscount.value) } : null,
      shippingPending: o.shippingPending,
      lines: o.items.map((i) => ({ skuId: i.skuId, sku: i.sku, title: i.title, qty: i.qty, unitPrice: i.unitPrice, note: i.note, available: i.available, discount: i.discount ? { kind: i.discount.kind as 'PERCENT' | 'AMOUNT', value: Number(i.discount.value) } : null })),
    };
    return (
      <div className="ops ops-quotations">
        <PageHeader title={`${L('أمر البيع', 'Sales order')} ${o.orderNumber}`} subtitle={L('أوامر البيع › تعديل المسودة', 'Sales orders › Edit draft')} />
        <SalesOrderDraftForm
          locale={locale}
          customers={customers.map((c) => ({ id: c.id, label: `${c.phone} · ${c.customerProfile?.legalName ?? c.customerProfile?.displayName ?? ''}`.trim() }))}
          channels={SALES_CHANNELS.map((c) => ({ ...c }))}
          initial={initial}
        />
        <div className="qt-filter-actions">
          <SalesOrderActions id={o.id} orderNumber={o.orderNumber} status={o.status} archived={false} canManage={canManage} canDecideCancellation={canDecide} cancellationByMe={false} locale={locale} />
        </div>
      </div>
    );
  }

  return (
    <div className="ops ops-quotations">
      <PageHeader
        title={`${L('أمر البيع', 'Sales order')} ${o.orderNumber}`}
        subtitle={L('أوامر البيع › عرض', 'Sales orders › View')}
        actions={<Link className="btn" href="/admin/sales/orders">{L('رجوع', 'Back')}</Link>}
      />
      {(o.status !== 'DRAFT' || o.archivedAt) && (
        <div className="qt-banner" role="status">
          {o.archivedAt ? L('هذا الأمر في المهملات. يمكن استعادته.', 'This order is in the trash. Restore it to continue.') : L('أنت تعرض أمر البيع هذا بوضع القراءة فقط.', 'You are viewing this sales order in read-only mode.')}
        </div>
      )}
      <div className="qt-info">
        <div className="qt-info-card"><span>{L('رقم أمر البيع', 'Sales order no.')}</span><strong><CopyValue value={o.orderNumber} label={L("رقم أمر البيع", "Sales order no.")} locale={locale} /></strong></div>
        <div className="qt-info-card"><span>{L('المعرّف العام', 'Public identifier')}</span><strong><CopyValue value={o.publicId ?? "—"} label={L("المعرّف العام", "Public identifier")} locale={locale} /></strong></div>
        <div className="qt-info-card"><span>{L('الحالة', 'Status')}</span><span className={`qt-status ${st.cls}`}>{locale === 'ar' ? st.ar : st.en}</span></div>
        <div className="qt-info-card"><span>{L('تاريخ التحديث', 'Updated')}</span><strong>{dtl(o.updatedAt)}</strong></div>
        {o.quotation && <div className="qt-info-card"><span>{L('عرض السعر', 'Quotation')}</span><Link className="qt-link" href={`/admin/sales/quotations/${o.quotation.id}`} dir="ltr">{o.quotation.quotationNumber}</Link></div>}
      </div>
      <div className="qt-detail">
        <div className="qt-detail-main">
          <div className="qt-info">
            <div className="qt-info-card"><span>{L('العميل', 'Customer')}</span><strong>{o.customerName ?? '—'}</strong><span dir="ltr">{o.customerPhone}</span></div>
            <div className="qt-info-card"><span>{L('قناة البيع', 'Sales channel')}</span><strong>{channelName(o.salesChannel)}</strong></div>
            <div className="qt-info-card"><span>{L('الفرع', 'Branch')}</span><strong>{L('الرئيسي (مؤقت)', 'Main (temporary)')}</strong></div>
            <div className="qt-info-card"><span>{L('تاريخ الإصدار', 'Issue date')}</span><strong>{day(o.issueDate) || '—'}</strong></div>
            <div className="qt-info-card"><span>{L('تاريخ التسليم', 'Delivery date')}</span><strong>{day(o.deliveryDate) || '—'}</strong></div>
            <div className="qt-info-card"><span>{L('عنوان التسليم', 'Delivery address')}</span><strong>{[addr.governorate, addr.area, addr.details].filter(Boolean).join(' · ') || '—'}</strong></div>
          </div>

          <div className="qt-section-title"><strong>{L('المنتجات', 'Products')}</strong></div>
          <div className="qt-tablewrap">
            <table className="qt-table qt-lines">
              <thead>
                <tr>
                  <th>#</th><th>{L('المنتج', 'Product')}</th><th className="num">{L('السعر', 'Price')}</th><th className="num">{L('الكمية', 'Qty')}</th>
                  <th>{L('ملاحظة', 'Note')}</th><th className="num">{L('إجمالي السطر', 'Line total')}</th>
                  {canManage && <th className="num">{L('التوفر', 'Available')}</th>}
                </tr>
              </thead>
              <tbody>
                {o.items.map((i, idx) => (
                  <tr key={i.id}>
                    <td>{idx + 1}</td>
                    <td><div>{i.title}</div><div className="qt-sub" dir="ltr">{i.sku}{i.barcode ? ` · ${i.barcode}` : ''}</div></td>
                    <td className="num">{Number(i.unitPrice).toLocaleString('en-US')}</td>
                    <td className="num">{i.qty}</td>
                    <td>{i.note ?? '—'}</td>
                    <td className="num">{Number(i.lineTotal).toLocaleString('en-US')}</td>
                    {canManage && (
                      <td className="num">
                        {i.available === null ? '—' : <span className={i.available < i.qty ? 'qt-warn' : ''}>{i.available}</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="qt-total">
            <span>{L('المجموع الفرعي', 'Subtotal')}: <Money value={o.subtotal} locale={locale} /></span>
            <span>{L('الشحن', 'Shipping')}: {o.shippingRequested ? <Money value={o.shippingFee} locale={locale} /> : L('غير مطلوب', 'Not requested')}</span>
            <strong>{L('الإجمالي', 'Total')}: <Money value={o.totalCod} locale={locale} /> IQD</strong>
          </div>
          {o.generalNote && <p className="qt-note">{o.generalNote}</p>}

          <div className="qt-section-title"><strong>{L('الإصدار والتسليم والفوترة', 'Issue, delivery and invoicing')}</strong></div>
          <ul className="qt-events">
            <li>{L('إشعارات التسليم', 'Delivery notices')}: {o.deliveryNotices.length === 0 ? '—' : o.deliveryNotices.map((d) => `${d.deliveryNoteNumber} (${d.status})`).join(' · ')}</li>
            {o.status === 'SUBMITTED' && <li><Link href={`/admin/sales/delivery-notes/new?orderId=${o.id}`}>{L('إنشاء إشعار تسليم لهذا الطلب', 'Create a delivery notification for this order')}</Link></li>}
            <li>{L('الفواتير', 'Invoices')}: {o.invoices.length === 0 ? '—' : o.invoices.map((i) => i.invoiceNumber).join(' · ')}</li>
            <li>{L('التجهيز', 'Fulfilment')}: {o.fulfillment ? `${o.fulfillment.documentNo} (${o.fulfillment.status})` : L('لم يبدأ بعد', 'Not started')}</li>
            {o.cancellation && <li>{L('طلب الإلغاء', 'Cancellation request')}: {o.cancellation.status} — {o.cancellation.reason}</li>}
          </ul>
        </div>

        <aside className="qt-detail-side">
          <div className="qt-section-title"><strong>{L('الخط الزمني والملاحظات', 'Timeline and notes')}</strong></div>
          <SalesOrderActions
            id={o.id}
            orderNumber={o.orderNumber}
            status={o.status}
            archived={Boolean(o.archivedAt)}
            canManage={canManage}
            canDecideCancellation={canDecide}
            cancellationByMe={Boolean(o.cancellation?.requestedByMe)}
            locale={locale}
          />
          <ul className="qt-events">
            {o.internalNotes.map((n) => (
              <li key={n.id}><div className="qt-sub">{dtl(n.createdAt)} · <span dir="ltr">{n.authorPhone}</span></div>{n.body}</li>
            ))}
          </ul>
          <ul className="qt-events">
            {o.timeline.map((t, idx) => (
              <li key={idx}><div className="qt-sub">{dtl(t.occurredAt)} · {t.actorPhone ?? L('النظام', 'System')}</div>{t.action}{t.reason ? ` — ${t.reason}` : ''}</li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}
