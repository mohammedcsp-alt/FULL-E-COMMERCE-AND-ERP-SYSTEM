import Link from 'next/link';
import { PageHeader, Money, Badge, Card } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { CreditNoteForm } from '../../_components/CreditNoteForm';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getSalesInvoice } from '@/modules/sales/invoices';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function SalesInvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.FINANCE_VIEW, `/admin/sales/invoices/${id}`);
  if (!g.ok) return g.node;
  const { L, locale } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا توجد فاتورة بهذا المعرّف.', 'No invoice with this identifier.')} />;
  let inv;
  try {
    inv = await getSalesInvoice(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا توجد فاتورة بهذا المعرّف.', 'No invoice with this identifier.')} />;
    throw e;
  }
  const customerName = inv.customer.legalName ?? inv.customer.displayName ?? '';

  return (
    <div className="ops">
      <PageHeader
        title={`${L('فاتورة', 'Invoice')} ${inv.invoiceNumber}`}
        subtitle={`${L('المراجعة', 'Revision')} ${inv.revision} · ${formatDateTime(inv.issuedAt, locale)}`}
        actions={
          <>
            <Link className="btn" href={`/admin/sales/invoices/${inv.id}/print?size=A4&lang=${locale}`}>{L('طباعة A4', 'Print A4')}</Link>
            <Link className="btn" href={`/admin/sales/invoices/${inv.id}/print?size=A5&lang=${locale}`}>{L('طباعة A5', 'Print A5')}</Link>
            <Link className="btn" href="/admin/sales/invoices">{L('العودة', 'Back')}</Link>
          </>
        }
      />
      <div className="ops-grid">
        <Card title={L('الفاتورة', 'Invoice')}>
          <dl className="ops-dl">
            <dt>{L('الحالة', 'Status')}</dt>
            <dd>{inv.status === 'ISSUED' ? <Badge tone="ok">{L('صادرة', 'Issued')}</Badge> : <Badge tone="warn">{L('مستبدلة', 'Superseded')}</Badge>}</dd>
            <dt>{L('الطلب', 'Order')}</dt>
            <dd className="code">{inv.order.orderNumber}</dd>
            <dt>{L('العميل', 'Customer')}</dt>
            <dd>{customerName && <div>{customerName}</div>}<span className="code">{inv.customer.phone}</span></dd>
            <dt>{L('عدد النسخ المطبوعة', 'Printed copies')}</dt>
            <dd>{inv.printCount}</dd>
          </dl>
        </Card>
        <Card title={L('المبالغ', 'Amounts')}>
          <dl className="ops-dl">
            <dt>{L('قيمة البضاعة', 'Goods')}</dt>
            <dd><Money value={inv.goodsTotal} locale={locale} /></dd>
            <dt>{L('أجر توصيل العميل', 'Customer delivery fee')}</dt>
            <dd><Money value={inv.customerDeliveryFee} locale={locale} /></dd>
            <dt>{L('الإجمالي', 'Total')}</dt>
            <dd><strong><Money value={inv.grandTotal} locale={locale} /></strong> {inv.currency}</dd>
          </dl>
        </Card>
      </div>
      <Card title={L('البنود', 'Lines')}>
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرمز', 'SKU')}</th>
                <th>{L('الصنف', 'Item')}</th>
                <th className="num">{L('الكمية', 'Qty')}</th>
                <th className="num">{L('سعر الوحدة', 'Unit price')}</th>
                <th className="num">{L('إجمالي البند', 'Line total')}</th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l, idx) => (
                <tr key={`${l.sku}-${idx}`}>
                  <td className="code">{l.sku}</td>
                  <td>{l.title}</td>
                  <td className="num">{l.qty}</td>
                  <td className="num"><Money value={l.unitPrice} locale={locale} /></td>
                  <td className="num"><Money value={l.lineTotal} locale={locale} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {inv.status === 'ISSUED' && g.user.permissions.has(PERMISSIONS.DELIVERY_NOTE_MANAGE) && (
        <Card title={L('إشعار تسليم', 'Delivery note')}>
          <Link className="btn btn-primary" href={`/admin/sales/delivery-notes/new?orderId=${inv.order.id}`}>{L('إصدار إشعار تسليم لهذا الطلب', 'Issue a delivery note for this order')}</Link>
        </Card>
      )}
      {inv.status === 'ISSUED' && g.user.permissions.has(PERMISSIONS.PAYMENT_RECORD) && (
        <Card title={L('دفعة', 'Payment')}>
          <Link className="btn btn-primary" href={`/admin/sales/payments/new?orderId=${inv.order.id}`}>{L('تسجيل دفعة لهذا الطلب', 'Record a payment for this order')}</Link>
        </Card>
      )}
      {inv.status === 'ISSUED' && g.user.permissions.has(PERMISSIONS.RETURN_MANAGE) && (
        <Card title={L('مرتجع', 'Return')}>
          <Link className="btn" href={`/admin/sales/returns/new?orderId=${inv.order.id}`}>{L('طلب مرتجع لهذا الطلب', 'Request a return for this order')}</Link>
        </Card>
      )}
      {inv.status === 'ISSUED' && g.user.permissions.has(PERMISSIONS.CREDIT_NOTE_MANAGE) && (
        <Card title={L('إشعار دائن جديد', 'New credit note')}>
          <CreditNoteForm invoiceId={inv.id} locale={locale} lines={inv.lines.map((l) => ({ sku: l.sku, title: l.title, qty: l.qty, lineTotal: l.lineTotal }))} />
        </Card>
      )}
      <Card title={L('المراجعات', 'Revisions')}>
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th className="num">{L('المراجعة', 'Revision')}</th>
                <th>{L('رقم', 'No.')}</th>
                <th className="num">{L('الإجمالي', 'Total')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('السبب', 'Reason')}</th>
                <th>{L('صدرت', 'Issued')}</th>
              </tr>
            </thead>
            <tbody>
              {inv.revisions.map((r) => (
                <tr key={r.id}>
                  <td className="num">{r.revision}</td>
                  <td className="code">{r.invoiceNumber}</td>
                  <td className="num"><Money value={r.grandTotal} locale={locale} /></td>
                  <td>{r.status}</td>
                  <td>{r.reason ?? '—'}</td>
                  <td>{formatDateTime(r.issuedAt, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
