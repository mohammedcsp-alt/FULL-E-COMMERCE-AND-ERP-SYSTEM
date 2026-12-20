import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { formatDateTime } from '@/lib/time';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { canViewStatement, getCustomerStatement, statementRangeFromParams } from '@/modules/sales/customer-statement';
import { PrintButton } from '@/app/admin/_components/PrintButton';
import { formatIqd } from '@/lib/money';
import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

type Lang = 'ar' | 'en' | 'bi';
const LANGS: Lang[] = ['ar', 'en', 'bi'];
const SIZES = ['A4', 'A5'] as const;

/**
 * Printable customer statement (ISSUE B). Outside the admin layout so the printed page is clean. Shows customer-facing
 * lines only (no internal approval or audit data). The browser's print dialog produces the PDF.
 */
export default async function CustomerStatementPrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.ADMIN_ACCESS, `/admin/sales/customers/${id}/statement/print`);
  if (!g.ok) return g.node;
  if (!canViewStatement(g.user)) return <p>Not allowed</p>;
  if (!isUuid(id)) return <p>Not found</p>;
  const size = (SIZES as readonly string[]).includes(sp.size ?? '') ? (sp.size as 'A4' | 'A5') : 'A4';
  const lang: Lang = LANGS.includes(sp.lang as Lang) ? (sp.lang as Lang) : g.locale;
  const qs = new URLSearchParams();
  if (sp.from) qs.set('from', sp.from);
  if (sp.to) qs.set('to', sp.to);
  let st;
  try {
    st = await getCustomerStatement(g.user, id, statementRangeFromParams(qs));
  } catch (e) {
    if (e instanceof AppError && (e.code === 'NOT_FOUND' || e.code === 'VALIDATION_ERROR')) return <p>{e.message}</p>;
    throw e;
  }
  const dirAttr = lang === 'ar' ? 'rtl' : 'ltr';
  const t = (ar: string, en: string): ReactNode => (lang === 'ar' ? ar : lang === 'en' ? en : `${ar} / ${en}`);
  const money = (v: string) => formatIqd(v, lang === 'ar' ? 'ar' : 'en');
  const nf = size === 'A5' ? '9pt' : '10.5pt';
  const printedAt = formatDateTime(new Date(), lang === 'ar' ? 'ar' : 'en');
  const periodText = `${sp.from ?? t('البداية', 'start')} → ${sp.to ?? t('الآن', 'now')}`;

  return (
    <div dir={dirAttr} data-print-doc="customer-statement" data-print-size={size} style={{ fontSize: nf, padding: size === 'A5' ? '8mm' : '14mm', fontFamily: 'system-ui, sans-serif' }}>
      <style>{`@page { size: ${size}; margin: 10mm; } @media print { .print-hide { display: none !important; } }`}</style>
      <div className="print-hide" style={{ marginBlockEnd: 12 }}>
        <PrintButton label={lang === 'ar' ? 'طباعة / حفظ كـ PDF' : 'Print / Save as PDF'} />
      </div>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: size === 'A5' ? '1.1rem' : '1.4rem' }}>{t('كشف حساب العميل', 'Customer Statement')}</h1>
          <div style={{ fontWeight: 700 }}>{st.customer.name}</div>
          <div dir="ltr">{st.customer.phone}</div>
        </div>
        <div style={{ textAlign: lang === 'ar' ? 'left' : 'right' }}>
          <div>{t('الفترة', 'Period')}: <span dir="ltr">{periodText}</span></div>
          <div>{t('تاريخ الطباعة', 'Printed')}: {printedAt}</div>
        </div>
      </header>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginBlockStart: 12 }}>
        <thead>
          <tr style={{ borderBlockEnd: '1px solid #000' }}>
            <th style={{ textAlign: 'start', padding: 3 }}>{t('التاريخ', 'Date')}</th>
            <th style={{ textAlign: 'start', padding: 3 }}>{t('المرجع', 'Reference')}</th>
            <th style={{ textAlign: 'start', padding: 3 }}>{t('الوصف', 'Description')}</th>
            <th style={{ textAlign: 'end', padding: 3 }}>{t('مدين', 'Debit')}</th>
            <th style={{ textAlign: 'end', padding: 3 }}>{t('دائن', 'Credit')}</th>
            <th style={{ textAlign: 'end', padding: 3 }}>{t('الرصيد', 'Balance')}</th>
          </tr>
        </thead>
        <tbody>
          <tr style={{ borderBlockEnd: '1px solid #ccc', fontWeight: 700 }}>
            <td colSpan={5} style={{ padding: 3 }}>{t('الرصيد الافتتاحي', 'Opening balance')}</td>
            <td style={{ padding: 3, textAlign: 'end' }}>{money(st.openingBalance)}</td>
          </tr>
          {st.rows.map((r, idx) => (
            <tr key={`${r.reference}-${r.type}-${idx}`} style={{ borderBlockEnd: '1px solid #eee', color: r.parent ? '#555' : undefined }}>
              <td style={{ padding: 3, whiteSpace: 'nowrap' }}>{formatDateTime(new Date(r.date), lang === 'ar' ? 'ar' : 'en')}</td>
              <td dir="ltr" style={{ padding: 3 }}>{r.reference}</td>
              <td style={{ padding: 3 }}>{r.description}</td>
              <td style={{ padding: 3, textAlign: 'end' }}>{r.debit !== null && r.debit !== '0' ? money(r.debit) : ''}</td>
              <td style={{ padding: 3, textAlign: 'end' }}>{r.credit !== null && r.credit !== '0' ? money(r.credit) : ''}</td>
              <td style={{ padding: 3, textAlign: 'end' }}>{r.balance !== null ? money(r.balance) : ''}</td>
            </tr>
          ))}
          <tr style={{ borderBlockStart: '1px solid #000', fontWeight: 700 }}>
            <td colSpan={3} style={{ padding: 3 }}>{t('إجمالي الفترة / الرصيد الختامي', 'Period totals / closing balance')}</td>
            <td style={{ padding: 3, textAlign: 'end' }}>{money(st.periodTotals.debit)}</td>
            <td style={{ padding: 3, textAlign: 'end' }}>{money(st.periodTotals.credit)}</td>
            <td style={{ padding: 3, textAlign: 'end' }}>{money(st.closingBalance)}</td>
          </tr>
        </tbody>
      </table>

      <footer style={{ marginBlockStart: 14, fontSize: '0.8em', color: '#555' }}>
        <div>
          {t('الرصيد الموجب يعني أن العميل مدين؛ السالب يعني أن المبلغ مستحق للعميل. IQD.', 'Positive balance: the customer owes; negative: owed to the customer. All amounts IQD.')}
        </div>
        <div>
          {st.reconciles
            ? t('تمت مطابقة الرصيد مع السجلات.', 'Balance reconciled with the source records.')
            : t(`تنبيه: الرصيد غير متطابق مع السجلات (فرق ${st.difference}).`, `Warning: balance does not match the source records (difference ${st.difference}).`)}
        </div>
      </footer>
    </div>
  );
}
