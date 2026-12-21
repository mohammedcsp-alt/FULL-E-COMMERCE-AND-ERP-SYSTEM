import { notFound } from 'next/navigation';
import { PageHeader, Badge, Card } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { getRfq } from '@/modules/purchasing/rfq';
import { SUPPLIER_CURRENCIES } from '@/modules/purchasing/suppliers';
import { gatePage, isUuid, NotFoundCard } from '../../../_lib/gate';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function RfqDetail({ params }: { params: Promise<{ id: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/rfqs');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const { id } = await params;
  if (!isUuid(id)) return <NotFoundCard message={L('طلب عروض الأسعار غير موجود.', 'RFQ not found.')} />;
  const rfq = await getRfq(user, id).catch(() => null);
  if (!rfq) notFound();
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  const base = `/api/v1/admin/purchasing/rfqs/${rfq.id}`;
  const back = `/admin/purchasing/rfqs/${rfq.id}`;
  const suppliers = rfq.invitees.map((i) => i.supplier);
  return (
    <div className="ops">
      <PageHeader title={rfq.code} subtitle={rfq.note ?? undefined} />
      <p>
        <Badge tone={rfq.status === 'AWARDED' ? 'ok' : rfq.status === 'CANCELLED' ? 'danger' : 'neutral'}>{rfq.status}</Badge>
        {rfq.purchaseOrder && <span> · <a href={`/admin/purchasing/orders/${rfq.purchaseOrder.id}`}>{rfq.purchaseOrder.poNumber}</a></span>}
      </p>
      <table className="adm-table">
        <thead>
          <tr>
            <th>#</th><th>SKU</th><th>{L('الكمية', 'Qty')}</th>
            <th>{L('العروض (المورد: السعر/العملة/أيام التوريد)', 'Quotes (supplier: price/currency/lead days)')}</th>
          </tr>
        </thead>
        <tbody>
          {rfq.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.lineNo}</td>
              <td className="code">{l.sku.sku}</td>
              <td>{l.qty}</td>
              <td>{l.quotes.map((q) => `${q.supplier.nameEn}: ${q.unitPrice.toString()} ${q.currency} / ${q.leadTimeDays}d`).join(' · ') || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canManage && rfq.status === 'OPEN' && (
        <>
          <Card title={L('تسجيل عرض مورد (غير قابل للتعديل)', 'Record a supplier quote (immutable)')}>
            <ApiForm
              endpoint={`${base}/quotes`}
              successHref={back}
              submitLabel={L('تسجيل العرض', 'Record quote')}
              busyLabel={L('جارٍ الحفظ…', 'Saving…')}
              successMessage={L('تم تسجيل العرض.', 'Quote recorded.')}
              fields={[
                { name: 'supplierId', label: L('المورد', 'Supplier'), type: 'select', required: true, options: suppliers.map((s) => ({ value: s.id, label: s.nameEn })) },
                { name: 'currency', label: L('العملة', 'Currency'), type: 'select', required: true, options: SUPPLIER_CURRENCIES.map((c) => ({ value: c, label: c })), defaultValue: 'IQD' },
                { name: 'quotesText', label: L('سطر لكل بند: رقم البند, السعر, أيام التوريد', 'One line per line: line no, unit price, lead days'), type: 'textarea', required: true, dir: 'ltr' },
              ]}
            />
          </Card>
          <Card title={L('ترسية على مورد (ينشئ أمر شراء مسودة)', 'Award to a supplier (creates a draft PO)')}>
            <ApiForm
              endpoint={`${base}/award`}
              successHref={back}
              submitLabel={L('ترسية', 'Award')}
              busyLabel={L('جارٍ الترسية…', 'Awarding…')}
              successMessage={L('تمت الترسية وأُنشئ أمر الشراء.', 'Awarded and purchase order created.')}
              fields={[
                { name: 'supplierId', label: L('المورد', 'Supplier'), type: 'select', required: true, options: suppliers.map((s) => ({ value: s.id, label: s.nameEn })) },
                { name: 'fxRateToIqd', label: L('سعر الصرف إلى الدينار', 'Rate to IQD'), required: true, defaultValue: '1', dir: 'ltr' },
                { name: 'orderDate', label: L('تاريخ الأمر (YYYY-MM-DD)', 'Order date (YYYY-MM-DD)'), required: true, dir: 'ltr' },
              ]}
            />
          </Card>
          <Card title={L('إلغاء طلب عروض الأسعار', 'Cancel RFQ')}>
            <ApiForm endpoint={`${base}/cancel`} successHref={back} submitLabel={L('إلغاء', 'Cancel')} busyLabel={L('جارٍ الإلغاء…', 'Cancelling…')} successMessage={L('أُلغي الطلب.', 'RFQ cancelled.')} fields={[{ name: 'reason', label: L('السبب', 'Reason'), required: true }]} />
          </Card>
        </>
      )}
    </div>
  );
}
