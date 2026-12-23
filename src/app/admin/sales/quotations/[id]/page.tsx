import Link from 'next/link';
import { PageHeader, Money, Badge, Card } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { db } from '@/lib/db';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getQuotation } from '@/modules/sales/quotations';
import { QuotationDraftForm } from '../../_components/QuotationDraftForm';
import { QuotationActions } from '../../_components/QuotationActions';
import { QuotationTimeline } from '../../_components/QuotationTimeline';
import { QuotationLines } from '../../_components/QuotationLines';
import { CopyValue } from '../../_components/CopyValue';
import '../../../css/operations.css';
import '../../../css/quotations.css';

export const dynamic = 'force-dynamic';

const DISCOUNT_LIMIT_PERCENT = 10;

export default async function QuotationDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.QUOTATION_VIEW, `/admin/sales/quotations/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد عرض بهذا المعرّف.', 'No quotation with this identifier.')} />;
  let q;
  try {
    q = await getQuotation(id, { availability: user.permissions.has(PERMISSIONS.INVENTORY_VIEW) });
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد عرض بهذا المعرّف.', 'No quotation with this identifier.')} />;
    throw e;
  }
  const canManage = user.permissions.has(PERMISSIONS.QUOTATION_MANAGE);
  const canConvert = user.permissions.has(PERMISSIONS.QUOTATION_CONVERT);
  const addresses = (await db.address.findMany({ where: { customerId: q.customerId, deletedAt: null }, include: { governorate: true }, orderBy: { createdAt: 'asc' } })).map((a) => ({
    id: a.id,
    label: a.label ?? a.governorate.nameAr,
    detail: a.details,
  }));
  const editable = q.status === 'DRAFT' && !q.archivedAt && canManage;
  const dayOf = (d: Date) => new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
  const statusTone = q.status === 'CONVERTED' || q.status === 'ACCEPTED' ? 'ok' : q.status === 'REJECTED' || q.status === 'CANCELLED' || q.status === 'EXPIRED' ? 'danger' : 'neutral';
  const dtl = (d: Date | null | string) => (d ? formatDateTime(new Date(d), locale) : '—');

  return (
    <div className="ops ops-quotations">
      <PageHeader
        title={`${L('عرض السعر', 'Quotation')} ${q.quotationNumber}`}
        subtitle={L('عروض الأسعار › عرض', 'Quotations › View')}
        actions={
          <>
            <Link className="btn" href={`/admin/sales/quotations/${q.id}/print?lang=${locale}`}>{L('معاينة / PDF', 'Preview / PDF')}</Link>
            <Link className="btn" href="/admin/sales/quotations">{L('رجوع', 'Back')}</Link>
          </>
        }
      />
      {!editable && (
        <div className="qt-banner" role="status">
          {q.archivedAt ? L('هذا العرض في المهملات. يمكن استعادته لإكمال العمل عليه.', 'This quotation is in the trash. Restore it to continue.') : L('أنت تعرض عرض السعر هذا بوضع القراءة فقط.', 'You are viewing this quotation in read-only mode.')}
        </div>
      )}
      <div className="qt-info">
        <div><span className="qt-sub">{L('رقم عرض السعر', 'Quotation number')}</span><div className="code">{q.quotationNumber}</div></div>
        <div><span className="qt-sub">{L('المعرّف العام', 'Public identifier')}</span><div>{q.publicId ? <CopyValue value={q.publicId} label={L('نسخ المعرّف العام', 'Copy public identifier')} locale={locale} /> : '—'}</div></div>
        <div><span className="qt-sub">{L('الحالة', 'Status')}</span><div><Badge tone={statusTone}>{q.status}</Badge></div></div>
        <div><span className="qt-sub">{L('تاريخ الإصدار', 'Issue date')}</span><div>{dtl(q.issueDate)}</div></div>
        <div><span className="qt-sub">{L('الصلاحية', 'Valid until')}</span><div>{q.validUntil ? dtl(q.validUntil) : `${q.validityDays} ${L('أيام عند الإصدار', 'days from issue')}`}</div></div>
        <div><span className="qt-sub">{L('تاريخ التحديث', 'Last updated')}</span><div>{dtl(q.updatedAt)}</div></div>
        <div><span className="qt-sub">{L('العميل', 'Customer')}</span><div>{q.customerName ?? '—'} <span className="code qt-sub">{q.customerPhone}</span></div></div>
        {q.convertedOrder && (<div><span className="qt-sub">{L('أمر البيع', 'Sales order')}</span><div className="code">{q.convertedOrder.orderNumber}</div></div>)}
      </div>

      <div className="qt-detail">
        <div className="qt-detail-main">
          {editable ? (
            <QuotationDraftForm
              locale={locale}
              canManage={canManage}
              customers={[]}
              initial={{
                id: q.id,
                customerId: q.customerId,
                customerLabel: `${q.customerPhone}${q.customerName ? ` · ${q.customerName}` : ''}`,
                issueDate: dayOf(q.issueDate),
                validityDays: q.validityDays,
                notes: q.notes,
                terms: q.terms,
                items: q.items.map((i) => ({ skuId: i.skuId, sku: i.sku, title: i.title, qty: i.qty, listUnitPrice: i.listUnitPrice, discountPct: i.discountPct, note: i.note, available: i.available })),
                notesLog: q.internalNotes,
                timeline: q.timeline,
              }}
            />
          ) : (
            <Card title={L('المنتجات', 'Products')}>
              <QuotationLines
                locale={locale}
                total={q.subtotal}
                lines={q.items.map((i) => ({ id: i.id, sku: i.sku, barcode: i.barcode, title: i.title, qty: i.qty, listUnitPrice: i.listUnitPrice, discountPct: i.discountPct, unitPrice: i.unitPrice, lineTotal: i.lineTotal, note: i.note, available: i.available }))}
              />
              <p className="qt-sub">{L('الخصم فوق', 'Discounts above')} {DISCOUNT_LIMIT_PERCENT}% {L('تتطلب اعتماداً.', 'need approval.')} <Money value={q.subtotal} locale={locale} /></p>
              {q.notes && <p><strong>{L('ملاحظة عامة', 'General note')}:</strong> {q.notes}</p>}
              {q.terms && <p><strong>{L('الشروط', 'Terms')}:</strong> {q.terms}</p>}
            </Card>
          )}
          <Card title={L('الإجراءات', 'Actions')}>
            <QuotationActions
              id={q.id}
              status={q.status}
              archived={!!q.archivedAt}
              maxDiscountPct={DISCOUNT_LIMIT_PERCENT}
              canManage={canManage}
              canConvert={canConvert}
              addresses={addresses}
              locale={locale}
            />
            {q.decisionNote && <p className="qt-sub">{L('ملاحظة القرار', 'Decision note')}: {q.decisionNote}</p>}
          </Card>
        </div>
        {!editable && (
          <div className="qt-detail-side">
            <QuotationTimeline locale={locale} quotationId={q.id} notes={q.internalNotes} timeline={q.timeline} canManage={canManage} />
          </div>
        )}
      </div>
    </div>
  );
}
