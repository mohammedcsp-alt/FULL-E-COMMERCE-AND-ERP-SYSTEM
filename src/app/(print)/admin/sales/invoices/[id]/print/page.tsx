import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { formatDateTime } from '@/lib/time';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getSalesInvoice, recordInvoicePrint } from '@/modules/sales/invoices';
import { PrintButton } from '@/app/admin/_components/PrintButton';
import { formatIqd } from '@/lib/money';
import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

type Lang = 'ar' | 'en' | 'bi';
const LANGS: Lang[] = ['ar', 'en', 'bi'];
const SIZES = ['A4', 'A5'] as const;

/**
 * Printable sales invoice (SAL-06). Outside the admin layout so the printed page is clean. Shows customer-facing data
 * only (no fulfillment or internal notes). The browser's print dialog produces the PDF. Each render counts one printed copy.
 */
export default async function SalesInvoicePrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.FINANCE_VIEW, `/admin/sales/invoices/${id}`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) return <p>Not found</p>;
  const size = (SIZES as readonly string[]).includes(sp.size ?? '') ? (sp.size as 'A4' | 'A5') : 'A4';
  const lang: Lang = LANGS.includes(sp.lang as Lang) ? (sp.lang as Lang) : g.locale;
  let inv;
  try {
    inv = await getSalesInvoice(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <p>Not found</p>;
    throw e;
  }
  const printCount = await recordInvoicePrint(id, g.user.id);
  const dirAttr = lang === 'ar' ? 'rtl' : 'ltr';
  const t = (ar: string, en: string): ReactNode => (lang === 'ar' ? ar : lang === 'en' ? en : `${ar} / ${en}`);
  const money = (v: string) => `${formatIqd(v, lang === 'ar' ? 'ar' : 'en')}`;
  const customerName = inv.customer.legalName ?? inv.customer.displayName ?? '';
  const nf = size === 'A5' ? '10.5pt' : '12pt';

  return (
    <div dir={dirAttr} data-print-doc="sales-invoice" data-print-size={size} style={{ fontSize: nf, padding: size === 'A5' ? '10mm' : '16mm', fontFamily: 'system-ui, sans-serif' }}>
      <style>{`@page { size: ${size}; margin: 10mm; } @media print { .print-hide { display: none !important; } }`}</style>
      <div className="print-hide" style={{ marginBlockEnd: 12 }}>
        <PrintButton label={lang === 'ar' ? 'طباعة / حفظ كـ PDF' : 'Print / Save as PDF'} />
      </div>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: size === 'A5' ? '1.2rem' : '1.5rem' }}>{t('فاتورة مبيعات', 'Sales Invoice')}</h1>
          <div dir="ltr" style={{ fontWeight: 700 }}>{inv.invoiceNumber}</div>
          {inv.revision > 1 && <div>{t(`مراجعة ${inv.revision}`, `Revision ${inv.revision}`)}</div>}
        </div>
        <div style={{ textAlign: lang === 'ar' ? 'left' : 'right' }}>
          <div>{t('رقم الطلب', 'Order no.')}: <span dir="ltr">{inv.order.orderNumber}</span></div>
          <div>{t('التاريخ', 'Date')}: {formatDateTime(inv.issuedAt, lang === 'ar' ? 'ar' : 'en')}</div>
        </div>
      </header>
      <section style={{ margin: '12px 0' }}>
        <div>{t('العميل', 'Customer')}: {customerName}</div>
        <div>{t('الهاتف', 'Phone')}: <span dir="ltr">{inv.customer.phone}</span></div>
      </section>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBlockEnd: '1px solid #000' }}>
            <th style={{ textAlign: 'start', padding: 4 }}>{t('الرمز', 'SKU')}</th>
            <th style={{ textAlign: 'start', padding: 4 }}>{t('الصنف', 'Item')}</th>
            <th style={{ textAlign: 'end', padding: 4 }}>{t('الكمية', 'Qty')}</th>
            <th style={{ textAlign: 'end', padding: 4 }}>{t('سعر الوحدة', 'Unit price')}</th>
            <th style={{ textAlign: 'end', padding: 4 }}>{t('الإجمالي', 'Total')}</th>
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l, idx) => (
            <tr key={`${l.sku}-${idx}`} style={{ borderBlockEnd: '1px solid #ccc' }}>
              <td dir="ltr" style={{ padding: 4 }}>{l.sku}</td>
              <td style={{ padding: 4 }}>{l.title}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{l.qty}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{money(l.unitPrice)}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{money(l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section style={{ marginBlockStart: 12, marginInlineStart: 'auto', maxWidth: 320 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{t('قيمة البضاعة', 'Goods')}</span><span>{money(inv.goodsTotal)}</span></div>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{t('أجر التوصيل', 'Delivery fee')}</span><span>{money(inv.customerDeliveryFee)}</span></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, borderBlockStart: '1px solid #000' }}><span>{t('الإجمالي', 'Total')}</span><span>{money(inv.grandTotal)} {inv.currency}</span></div>
      </section>
      <footer style={{ marginBlockStart: 24, fontSize: '0.8em', color: '#555' }}>
        {t(`نسخة مطبوعة رقم ${printCount}`, `Printed copy no. ${printCount}`)}
      </footer>
    </div>
  );
}
