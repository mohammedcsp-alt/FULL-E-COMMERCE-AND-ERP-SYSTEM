import Link from 'next/link';
import { PageHeader, Money, Badge, Card, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { db } from '@/lib/db';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getQuotation } from '@/modules/sales/quotations';
import { QuotationEditor } from '../../_components/QuotationEditor';
import { QuotationActions } from '../../_components/QuotationActions';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function QuotationDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.QUOTATION_VIEW, `/admin/sales/quotations/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد عرض بهذا المعرّف.', 'No quotation with this identifier.')} />;
  let q;
  try {
    q = await getQuotation(id);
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
  return (
    <div className="ops">
      <PageHeader
        title={`${L('عرض سعر', 'Quotation')} ${q.quotationNumber}`}
        subtitle={`${q.customerPhone}${q.customerName ? ` · ${q.customerName}` : ''} · ${q.priceLevelCode}`}
        actions={
          <>
            <Link className="btn" href={`/admin/sales/quotations/${q.id}/print?lang=${locale}`}>{L('طباعة', 'Print')}</Link>
            <Link className="btn" href="/admin/sales/quotations">{L('العودة', 'Back')}</Link>
          </>
        }
      />
      <div className="ops-grid">
        <Card title={L('الحالة', 'Status')}>
          <dl className="ops-dl">
            <dt>{L('الحالة', 'Status')}</dt>
            <dd><Badge tone={q.status === 'CONVERTED' || q.status === 'ACCEPTED' ? 'ok' : q.status === 'REJECTED' || q.status === 'CANCELLED' || q.status === 'EXPIRED' ? 'danger' : 'neutral'}>{q.status}</Badge></dd>
            <dt>{L('الإجمالي', 'Subtotal')}</dt>
            <dd><Money value={q.subtotal} locale={locale} /></dd>
            <dt>{L('الصلاحية', 'Validity')}</dt>
            <dd>{q.validUntil ? `${L('حتى', 'until')} ${formatDateTime(q.validUntil, locale)}` : `${q.validityDays} ${L('أيام عند الإرسال', 'days from sending')}`}</dd>
            {q.convertedOrder && (<><dt>{L('أمر البيع', 'Sales order')}</dt><dd className="code">{q.convertedOrder.orderNumber}</dd></>)}
            {q.decisionNote && (<><dt>{L('ملاحظة القرار', 'Decision note')}</dt><dd>{q.decisionNote}</dd></>)}
          </dl>
          <QuotationActions id={q.id} status={q.status} canManage={canManage} canConvert={canConvert} addresses={addresses} locale={locale} />
        </Card>
        <Card title={L('الشروط', 'Terms')}>
          {q.notes && <p>{q.notes}</p>}
          {q.terms ? <p>{q.terms}</p> : <EmptyState>{L('لا توجد شروط مضافة.', 'No terms added.')}</EmptyState>}
        </Card>
      </div>
      {q.status === 'DRAFT' && canManage ? (
        <Card title={L('تعديل المسودة', 'Edit draft')}>
          <QuotationEditor
            locale={locale}
            initial={{ id: q.id, customerId: q.customerId, validityDays: q.validityDays, notes: q.notes, terms: q.terms, items: q.items.map((i) => ({ skuId: i.skuId, sku: i.sku, title: i.title, qty: i.qty, unitPrice: i.unitPrice })) }}
          />
        </Card>
      ) : (
        <Card title={L('البنود (أسعار مثبتة)', 'Lines (fixed prices)')}>
          <div className="table-wrap adm-table">
            <table>
              <thead>
                <tr>
                  <th>{L('الرمز', 'SKU')}</th>
                  <th>{L('الصنف', 'Item')}</th>
                  <th className="num">{L('الكمية', 'Qty')}</th>
                  <th className="num">{L('سعر الوحدة', 'Unit price')}</th>
                  <th className="num">{L('الإجمالي', 'Line total')}</th>
                </tr>
              </thead>
              <tbody>
                {q.items.map((i) => (
                  <tr key={i.id}>
                    <td className="code">{i.sku}</td>
                    <td>{i.title}</td>
                    <td className="num">{i.qty}</td>
                    <td className="num"><Money value={i.unitPrice} locale={locale} /></td>
                    <td className="num"><Money value={i.lineTotal} locale={locale} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
