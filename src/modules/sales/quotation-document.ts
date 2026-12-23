import type { getQuotation } from './quotations';

/**
 * Customer-facing quotation document (HTML). One renderer feeds the preview page and the PDF.
 * Never includes stock availability or internal notes. All dynamic text is HTML-escaped.
 */

export type DocLang = 'ar' | 'en';
export type QuotationForDoc = Awaited<ReturnType<typeof getQuotation>>;

export const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const fmt = (v: string | number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Number(v));

export const dateOf = (d: Date | string | null, lang: DocLang) =>
  d
    ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-IQ-u-nu-latn' : 'en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(d))
    : '—';

const STATUS_WATERMARK: Partial<Record<QuotationForDoc['status'], { ar: string; en: string }>> = {
  CANCELLED: { ar: 'ملغى', en: 'CANCELLED' },
  EXPIRED: { ar: 'منتهي الصلاحية', en: 'EXPIRED' },
  REJECTED: { ar: 'مرفوض', en: 'REJECTED' },
};

const STRINGS = {
  ar: {
    title: 'عرض سعر',
    number: 'رقم العرض',
    issued: 'تاريخ الإصدار',
    validUntil: 'صالح حتى',
    validityFrom: (d: number) => `${d} أيام من تاريخ الإرسال`,
    branch: 'الفرع',
    branchValue: 'الرئيسي (مؤقت)',
    customer: 'العميل',
    phone: 'الهاتف',
    sku: 'الرمز',
    item: 'الصنف',
    qty: 'الكمية',
    list: 'السعر المعتمد',
    disc: 'الخصم',
    unit: 'سعر الوحدة بعد الخصم',
    total: 'الإجمالي',
    note: 'ملاحظة',
    subtotal: 'المجموع الفرعي',
    currency: 'العملة',
    currencyValue: 'دينار عراقي (IQD)',
    terms: 'الشروط والأحكام',
    defaultTerms: 'الأسعار سارية حتى تاريخ الصلاحية أعلاه. أجر التوصيل يُحدَّد عند تحويل العرض إلى طلب حسب عنوان التسليم.',
    notes: 'ملاحظات',
    signature: 'توقيع المفوض',
    approved: 'اعتماد العميل',
    page: 'صفحة',
    of: 'من',
    generated: 'أُنشئ في',
  },
  en: {
    title: 'Quotation',
    number: 'Quotation no.',
    issued: 'Issue date',
    validUntil: 'Valid until',
    validityFrom: (d: number) => `${d} days from sending`,
    branch: 'Branch',
    branchValue: 'Main (temporary)',
    customer: 'Customer',
    phone: 'Phone',
    sku: 'SKU',
    item: 'Item',
    qty: 'Qty',
    list: 'Approved list price',
    disc: 'Discount',
    unit: 'Unit price after discount',
    total: 'Line total',
    note: 'Note',
    subtotal: 'Subtotal',
    currency: 'Currency',
    currencyValue: 'Iraqi dinar (IQD)',
    terms: 'Terms and conditions',
    defaultTerms: 'Prices are valid until the validity date above. The delivery fee is confirmed when the quotation is converted, based on the delivery address.',
    notes: 'Notes',
    signature: 'Authorised signatory',
    approved: 'Customer approval',
    page: 'Page',
    of: 'of',
    generated: 'Generated',
  },
} as const;

function renderOne(q: QuotationForDoc, lang: DocLang, index: number, total: number): string {
  const s = STRINGS[lang];
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const watermark = STATUS_WATERMARK[q.status];
  const validUntil = q.validUntil ? dateOf(q.validUntil, lang) : s.validityFrom(q.validityDays);
  const rows = q.items
    .map(
      (i, n) => `<tr>
        <td class="c-n">${n + 1}</td>
        <td dir="ltr" class="c-sku">${esc(i.sku)}</td>
        <td><div class="item">${esc(i.title)}</div>${i.note ? `<div class="line-note">${esc(i.note)}</div>` : ''}</td>
        <td class="num">${fmt(i.qty)}</td>
        <td class="num">${fmt(i.listUnitPrice)}</td>
        <td class="num">${i.discountPct ? `${i.discountPct}%` : '—'}</td>
        <td class="num">${fmt(i.unitPrice)}</td>
        <td class="num strong">${fmt(i.lineTotal)}</td>
      </tr>`,
    )
    .join('');
  const notesBlock = q.notes ? `<div class="box"><div class="box-h">${s.notes}</div><p>${esc(q.notes)}</p></div>` : '';
  return `<section class="page" dir="${dir}" lang="${lang}">
    ${watermark ? `<div class="watermark" aria-hidden="true">${esc(lang === 'ar' ? watermark.ar : watermark.en)}</div>` : ''}
    <header class="head">
      <div class="brand">
        <div class="logo">SN</div>
        <div><div class="brand-name">SupplyNest</div><div class="brand-sub">${lang === 'ar' ? 'سبلاي نست' : 'Supply chain and distribution'}</div></div>
      </div>
      <div class="doc-title">
        <div class="doc-kind">${s.title}</div>
        <div class="doc-no" dir="ltr">${esc(q.quotationNumber)}</div>
      </div>
    </header>
    <div class="meta">
      <div class="card">
        <div class="card-h">${s.customer}</div>
        <div class="strong">${esc(q.customerName ?? '—')}</div>
        <div dir="ltr">${s.phone}: ${esc(q.customerPhone)}</div>
      </div>
      <div class="card">
        <div class="card-h">${s.number}</div>
        <dl>
          <dt>${s.issued}</dt><dd>${dateOf(q.issueDate, lang)}</dd>
          <dt>${s.validUntil}</dt><dd>${validUntil}</dd>
          <dt>${s.branch}</dt><dd>${s.branchValue}</dd>
          <dt>${s.currency}</dt><dd>${s.currencyValue}</dd>
        </dl>
      </div>
    </div>
    <table class="lines">
      <thead><tr>
        <th class="c-n">#</th><th>${s.sku}</th><th>${s.item}</th><th class="num">${s.qty}</th>
        <th class="num">${s.list}</th><th class="num">${s.disc}</th><th class="num">${s.unit}</th><th class="num">${s.total}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="totals">
      <div class="tot-row grand"><span>${s.subtotal}</span><span class="num">${fmt(q.subtotal)} IQD</span></div>
    </div>
    ${notesBlock}
    <div class="box"><div class="box-h">${s.terms}</div><p>${q.terms ? esc(q.terms) : s.defaultTerms}</p></div>
    <div class="sign">
      <div><div class="sign-line"></div>${s.signature}</div>
      <div><div class="sign-line"></div>${s.approved}</div>
    </div>
    <footer class="foot">
      <span>SupplyNest · <span dir="ltr">${esc(q.quotationNumber)}</span></span>
      <span>${s.page} ${index + 1} ${s.of} ${total}</span>
    </footer>
  </section>`;
}

export const DOCUMENT_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#1d2330;font-family:"Segoe UI","Noto Sans Arabic","Tahoma",system-ui,sans-serif;font-size:12px;line-height:1.5}
.page{position:relative;min-height:273mm;padding:12mm 14mm 16mm;page-break-after:always;overflow:hidden}
.page:last-child{page-break-after:auto}
.head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0f6b5c;padding-bottom:10px;gap:12px}
.brand{display:flex;align-items:center;gap:10px}
.logo{width:42px;height:42px;border-radius:10px;background:#0f6b5c;color:#fff;font-weight:800;display:flex;align-items:center;justify-content:center;font-size:15px}
.brand-name{font-size:18px;font-weight:800;color:#0f6b5c}
.brand-sub{font-size:10px;color:#6b7280}
.doc-title{text-align:end}
.doc-kind{font-size:20px;font-weight:800;letter-spacing:.04em;text-transform:uppercase}
.doc-no{font-size:13px;color:#374151;font-weight:600}
.meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
.card{border:1px solid #d9dee7;border-radius:8px;padding:9px 11px}
.card-h{font-size:10px;text-transform:uppercase;color:#6b7280;letter-spacing:.06em;margin-bottom:4px}
dl{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;margin:0}
dt{color:#6b7280}dd{margin:0;font-weight:600}
.strong{font-weight:700}
table.lines{width:100%;border-collapse:collapse;margin-top:6px}
.lines th{background:#0f6b5c;color:#fff;font-weight:700;padding:7px 6px;text-align:start;font-size:11px}
.lines td{border-bottom:1px solid #e5e7eb;padding:7px 6px;vertical-align:top}
.lines tbody tr:nth-child(even) td{background:#f8faf9}
.num{text-align:end!important;white-space:nowrap;font-variant-numeric:tabular-nums}
.c-n{width:26px;text-align:center}
.c-sku{font-family:Consolas,monospace;font-size:11px;white-space:nowrap}
.item{font-weight:600}
.line-note{font-size:10px;color:#6b7280;margin-top:2px}
.totals{display:flex;justify-content:flex-end;margin-top:10px}
.tot-row{display:flex;justify-content:space-between;gap:30px;min-width:260px;padding:6px 0}
.tot-row.grand{font-size:14px;font-weight:800;border-top:2px solid #0f6b5c;color:#0f6b5c}
.box{margin-top:12px;border:1px solid #e5e7eb;border-radius:8px;padding:9px 11px}
.box-h{font-weight:700;margin-bottom:3px;color:#0f6b5c}
.box p{margin:0;white-space:pre-wrap}
.sign{display:flex;justify-content:space-between;gap:40px;margin-top:34px}
.sign>div{flex:1;text-align:center;color:#374151;font-size:11px}
.sign-line{border-top:1px solid #6b7280;margin-bottom:6px;height:28px}
.foot{position:absolute;left:14mm;right:14mm;bottom:8mm;display:flex;justify-content:space-between;font-size:10px;color:#6b7280;border-top:1px solid #e5e7eb;padding-top:4px}
.watermark{position:absolute;top:42%;left:0;right:0;text-align:center;font-size:72px;font-weight:900;letter-spacing:.1em;color:rgba(180,40,40,.12);transform:rotate(-24deg);pointer-events:none}
@media print{.page{min-height:0}}
`;

/** Full HTML document for one or more quotations. Each quotation starts on a new page. */
export function renderQuotationDocument(quotations: QuotationForDoc[], lang: DocLang): string {
  const title = quotations.length === 1 ? `${STRINGS[lang].title} ${quotations[0].quotationNumber}` : `${STRINGS[lang].title} (${quotations.length})`;
  const pages = quotations.map((q, i) => renderOne(q, lang, i, quotations.length)).join('\n');
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${DOCUMENT_CSS}@page{size:A4;margin:0}</style></head><body>${pages}</body></html>`;
}
