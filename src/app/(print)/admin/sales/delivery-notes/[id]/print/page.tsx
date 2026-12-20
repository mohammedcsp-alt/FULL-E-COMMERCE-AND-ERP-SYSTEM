import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { formatDateTime } from '@/lib/time';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getDeliveryNote, recordDeliveryNotePrint } from '@/modules/sales/delivery-notes';
import { PrintButton } from '@/app/admin/_components/PrintButton';
import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

type Lang = 'ar' | 'en' | 'bi';
const LANGS: Lang[] = ['ar', 'en', 'bi'];
const SIZES = ['A4', 'A5'] as const;
type Recipient = { recipientName?: string; recipientPhone?: string; details?: string };

/**
 * Printable delivery note (V3.4). Quantities, recipient and courier only. Prices never appear on this document.
 * Outside the admin layout. Each render counts one printed copy.
 */
export default async function DeliveryNotePrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_VIEW, `/admin/sales/delivery-notes/${id}`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) return <p>Not found</p>;
  const size = (SIZES as readonly string[]).includes(sp.size ?? '') ? (sp.size as 'A4' | 'A5') : 'A4';
  const lang: Lang = LANGS.includes(sp.lang as Lang) ? (sp.lang as Lang) : g.locale;
  let d;
  try {
    d = await getDeliveryNote(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <p>Not found</p>;
    throw e;
  }
  await recordDeliveryNotePrint(g.user, id);
  const r = (d.recipient ?? {}) as Recipient;
  const t = (ar: string, en: string): ReactNode => (lang === 'ar' ? ar : lang === 'en' ? en : `${ar} / ${en}`);
  const nf = size === 'A5' ? '10.5pt' : '12pt';

  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} data-print-doc="delivery-note" data-print-size={size} style={{ fontSize: nf, padding: size === 'A5' ? '10mm' : '16mm', fontFamily: 'system-ui, sans-serif' }}>
      <style>{`@page { size: ${size}; margin: 10mm; } @media print { .print-hide { display: none !important; } }`}</style>
      <div className="print-hide" style={{ marginBlockEnd: 12 }}>
        <PrintButton label={lang === 'ar' ? 'طباعة / حفظ كـ PDF' : 'Print / Save as PDF'} />
      </div>
      <header style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: size === 'A5' ? '1.2rem' : '1.5rem' }}>{t('إشعار تسليم', 'Delivery Note')}</h1>
          <div dir="ltr" style={{ fontWeight: 700 }}>{d.deliveryNoteNumber}</div>
        </div>
        <div style={{ textAlign: lang === 'ar' ? 'left' : 'right' }}>
          <div>{t('رقم الطلب', 'Order no.')}: <span dir="ltr">{d.order.orderNumber}</span></div>
          <div>{t('التاريخ', 'Date')}: {formatDateTime(d.issuedAt, lang === 'ar' ? 'ar' : 'en')}</div>
          {d.courierName && <div>{t('شركة التوصيل', 'Courier')}: {d.courierName}</div>}
        </div>
      </header>
      <section style={{ margin: '12px 0', borderTop: '1px solid #999', paddingTop: 8 }}>
        <div>{t('المستلم', 'Recipient')}: {r.recipientName ?? ''}</div>
        <div dir="ltr">{r.recipientPhone ?? ''}</div>
        <div>{r.details ?? ''}</div>
      </section>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ borderBottom: '1px solid #000', textAlign: 'start', padding: 4 }}>{t('الرمز', 'SKU')}</th>
            <th style={{ borderBottom: '1px solid #000', textAlign: 'start', padding: 4 }}>{t('الصنف', 'Item')}</th>
            <th style={{ borderBottom: '1px solid #000', textAlign: 'end', padding: 4 }}>{t('الكمية', 'Qty')}</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.sku}>
              <td dir="ltr" style={{ padding: 4 }}>{l.sku}</td>
              <td style={{ padding: 4 }}>{l.title}</td>
              <td style={{ padding: 4, textAlign: 'end' }}>{l.qty}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <footer style={{ marginTop: 32, display: 'flex', justifyContent: 'space-between' }}>
        <div>{t('توقيع المستلم', 'Recipient signature')}: ____________________</div>
        <div>{t('توقيع المُسلِّم', 'Dispatcher signature')}: ____________________</div>
      </footer>
      {d.status === 'CANCELLED' && <p style={{ color: '#b00', fontWeight: 700 }}>{t('ملغى', 'CANCELLED')}</p>}
    </div>
  );
}
