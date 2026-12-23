import { DOCUMENT_CSS, esc, fmt, dateOf, type DocLang } from './quotation-document';
import type { SalesOrderForDoc } from './sales-orders';

/**
 * Customer-facing sales order document (HTML). Shared by the preview page, PDF and Excel. Never shows stock
 * availability, internal notes or cancellation reasons. All dynamic text is HTML-escaped.
 */

const T = {
  ar: {
    title: 'أمر بيع', number: 'رقم أمر البيع', issued: 'تاريخ الإصدار', delivery: 'تاريخ التسليم', channel: 'قناة البيع',
    branch: 'الفرع', branchValue: 'الرئيسي (مؤقت)', customer: 'العميل', phone: 'الهاتف', address: 'عنوان التسليم',
    sku: 'الرمز', item: 'الصنف', qty: 'الكمية', unit: 'سعر الوحدة', total: 'إجمالي السطر', note: 'ملاحظة',
    subtotal: 'المجموع الفرعي', shipping: 'أجور الشحن', grand: 'الإجمالي', currency: 'العملة', currencyValue: 'دينار عراقي (IQD)',
    notes: 'ملاحظات', sign: 'توقيع المفوض', page: 'صفحة', of: 'من', draft: 'مسودة', pending: 'بانتظار الإصدار',
    cancelled: 'ملغى', shipYes: 'مطلوب', shipNo: 'غير مطلوب', channels: { WHOLESALE: 'جملة', RETAIL: 'مفرق' } as Record<string, string>,
  },
  en: {
    title: 'Sales order', number: 'Sales order no.', issued: 'Issue date', delivery: 'Delivery date', channel: 'Sales channel',
    branch: 'Branch', branchValue: 'Main (temporary)', customer: 'Customer', phone: 'Phone', address: 'Delivery address',
    sku: 'SKU', item: 'Item', qty: 'Qty', unit: 'Unit price', total: 'Line total', note: 'Note',
    subtotal: 'Subtotal', shipping: 'Shipping', grand: 'Total', currency: 'Currency', currencyValue: 'Iraqi dinar (IQD)',
    notes: 'Notes', sign: 'Authorised signatory', page: 'Page', of: 'of', draft: 'Draft', pending: 'Pending issue',
    cancelled: 'CANCELLED', shipYes: 'Requested', shipNo: 'Not requested', channels: { WHOLESALE: 'Wholesale', RETAIL: 'Retail' } as Record<string, string>,
  },
} as const;

type Addr = { label?: string | null; governorate?: string | null; area?: string | null; details?: string | null; recipientName?: string | null; recipientPhone?: string | null };

function renderOne(o: SalesOrderForDoc, lang: DocLang, index: number, total: number): string {
  const t = T[lang];
  const addr = (o.addressSnapshot ?? {}) as Addr;
  const watermark = o.status === 'CANCELLED' ? t.cancelled : o.status === 'DRAFT' ? t.draft : null;
  const rows = o.items
    .map(
      (i, n) => `<tr>
        <td class="c-n">${n + 1}</td>
        <td dir="ltr" class="c-sku">${esc(i.sku)}</td>
        <td><div class="item">${esc(i.title)}</div>${i.note ? `<div class="line-note">${esc(i.note)}</div>` : ''}</td>
        <td class="num">${fmt(i.qty)}</td>
        <td class="num">${fmt(i.unitPrice)}</td>
        <td class="num strong">${fmt(i.lineTotal)}</td>
      </tr>`,
    )
    .join('');
  const addressLine = [addr.governorate, addr.area, addr.details].filter(Boolean).map((v) => esc(v)).join(' · ');
  return `<section class="page" dir="${lang === 'ar' ? 'rtl' : 'ltr'}" lang="${lang}">
    ${watermark ? `<div class="watermark" aria-hidden="true">${esc(watermark)}</div>` : ''}
    <header class="head">
      <div class="brand">
        <div class="logo">SN</div>
        <div><div class="brand-name">SupplyNest</div><div class="brand-sub">${lang === 'ar' ? 'سبلاي نست' : 'Supply chain and distribution'}</div></div>
      </div>
      <div class="doc-title">
        <div class="doc-kind">${t.title}</div>
        <div class="doc-no" dir="ltr">${esc(o.orderNumber)}</div>
      </div>
    </header>
    <div class="meta">
      <div class="card">
        <div class="card-h">${t.customer}</div>
        <div class="strong">${esc(o.customerName ?? '—')}</div>
        <div dir="ltr">${t.phone}: ${esc(o.customerPhone)}</div>
        <div class="sub">${t.address}: ${addressLine || '—'}</div>
      </div>
      <div class="card">
        <div class="card-h">${t.number}</div>
        <dl>
          <dt>${t.issued}</dt><dd>${o.issueDate ? dateOf(o.issueDate, lang) : '—'}</dd>
          <dt>${t.delivery}</dt><dd>${o.deliveryDate ? dateOf(o.deliveryDate, lang) : '—'}</dd>
          <dt>${t.channel}</dt><dd>${esc(t.channels[o.salesChannel] ?? o.salesChannel)}</dd>
          <dt>${t.branch}</dt><dd>${t.branchValue}</dd>
          <dt>${t.currency}</dt><dd>${t.currencyValue}</dd>
        </dl>
      </div>
    </div>
    <table class="lines">
      <thead><tr>
        <th class="c-n">#</th><th>${t.sku}</th><th>${t.item}</th><th class="num">${t.qty}</th><th class="num">${t.unit}</th><th class="num">${t.total}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="totals">
      <div class="tot-row"><span>${t.subtotal}</span><span class="num">${fmt(o.subtotal)} IQD</span></div>
      <div class="tot-row"><span>${t.shipping}</span><span class="num">${o.shippingRequested ? fmt(o.shippingFee) + ' IQD' : t.shipNo}</span></div>
      <div class="tot-row grand"><span>${t.grand}</span><span class="num">${fmt(o.totalCod)} IQD</span></div>
    </div>
    ${o.generalNote ? `<div class="box"><div class="box-h">${t.notes}</div><p>${esc(o.generalNote)}</p></div>` : ''}
    <div class="sign">
      <div><div class="sign-line"></div>${t.sign}</div>
    </div>
    <footer class="foot">
      <span>SupplyNest · <span dir="ltr">${esc(o.orderNumber)}</span></span>
      <span>${t.page} ${index + 1} ${t.of} ${total}</span>
    </footer>
  </section>`;
}

export function renderSalesOrderDocument(orders: SalesOrderForDoc[], lang: DocLang): string {
  const title = orders.length === 1 ? `${T[lang].title} ${orders[0].orderNumber}` : `${T[lang].title} (${orders.length})`;
  const pages = orders.map((o, i) => renderOne(o, lang, i, orders.length)).join('\n');
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${DOCUMENT_CSS}@page{size:A4;margin:0}</style></head><body>${pages}</body></html>`;
}
