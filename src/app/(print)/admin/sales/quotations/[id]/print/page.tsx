import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { formatDateTime } from '@/lib/time';
import { formatIqd } from '@/lib/money';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getQuotation } from '@/modules/sales/quotations';
import { PrintButton } from '@/app/admin/_components/PrintButton';
import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

type Lang = 'ar' | 'en' | 'bi';

/** Printable quotation (customer-facing). Shows fixed prices and validity; no internal notes. Browser print produces the PDF. */
export default async function QuotationPrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.QUOTATION_VIEW, `/admin/sales/quotations/${id}`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) return <p>Not found</p>;
  const lang: Lang = sp.lang === 'en' || sp.lang === 'bi' ? sp.lang : 'ar';
  let q;
  try {
    q = await getQuotation(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <p>Not found</p>;
    throw e;
  }
  const t = (ar: string, en: string): ReactNode => (lang === 'ar' ? ar : lang === 'en' ? en : `${ar} / ${en}`);
  const money = (v: string) => formatIqd(v, lang === 'en' ? 'en' : 'ar');
  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} data-print-doc="quotation" style={{ padding: '16mm', fontFamily: 'system-ui, sans-serif' }}>
      <style>{'@page { size: A4; margin: 10mm; } @media print { .print-hide { display: none !important; } }'}</style>
      <div className="print-hide" style={{ marginBlockEnd: 12 }}>
        <PrintButton label={lang === 'ar' ? 'طباعة / حفظ كـ PDF' : 'Print / Save as PDF'} />
      </div>
      <h1 style={{ margin: 0 }}>{t('عرض سعر', 'Quotation')} <span dir="ltr">{q.quotationNumber}</span></h1>
      <div>{t('العميل', 'Customer')}: {q.customerName ?? ''} <span dir="ltr">{q.customerPhone}</span></div>
      <div>{t('صالح حتى', 'Valid until')}: {q.validUntil ? formatDateTime(q.validUntil, lang === 'en' ? 'en' : 'ar') : t(`${q.validityDays} أيام من الإرسال`, `${q.validityDays} days from sending`)}</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBlockStart: 12 }}>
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
          {q.items.map((i) => (
            <tr key={i.id} style={{ borderBlockEnd: '1px solid #ccc' }}>
              <td dir="ltr" style={{ padding: 4 }}>{i.sku}</td>
              <td style={{ padding: 4 }}>{i.title}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{i.qty}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{money(i.unitPrice)}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{money(i.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginBlockStart: 12, fontWeight: 700 }}>{t('الإجمالي (قبل أجر التوصيل)', 'Subtotal (before delivery fee)')}: {money(q.subtotal)} {q.currency}</div>
      {q.terms && <p style={{ marginBlockStart: 16 }}>{t('الشروط', 'Terms')}: {q.terms}</p>}
      <p style={{ marginBlockStart: 16, fontSize: '0.85em', color: '#555' }}>{t('أجر التوصيل يُحدَّد عند تحويل العرض إلى طلب حسب عنوان التسليم.', 'The delivery fee is confirmed when the quotation is converted, based on the delivery address.')}</p>
    </div>
  );
}
