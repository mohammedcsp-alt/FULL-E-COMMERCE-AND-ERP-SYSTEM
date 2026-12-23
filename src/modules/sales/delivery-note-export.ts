import 'server-only';
import ExcelJS from 'exceljs';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { getDeliveryNote, STATUS_LABELS } from '@/modules/sales/delivery-notes';
import { DOCUMENT_CSS, esc } from '@/modules/sales/quotation-document';

/** Delivery notification exports: register workbook (Excel), line workbook, and printable HTML (for PDF). Audited. */

export type DnDetail = Awaited<ReturnType<typeof getDeliveryNote>>;

export async function loadDeliveryNotesForExport(actor: CurrentUser, ids: string[], format: string): Promise<DnDetail[]> {
  if (!actor.permissions.has(PERMISSIONS.DELIVERY_NOTE_VIEW)) throw errors.forbidden();
  const rows = await db.deliveryNote.findMany({ where: { id: { in: ids } }, select: { id: true } });
  if (rows.length === 0) throw errors.notFound('No delivery notifications found');
  const details: DnDetail[] = [];
  for (const r of rows) details.push(await getDeliveryNote(actor, r.id));
  details.sort((a, b) => a.deliveryNoteNumber.localeCompare(b.deliveryNoteNumber));
  await db.$transaction(async (tx) => {
    await writeAudit(tx, { actorId: actor.id, action: 'delivery_note.export', entityType: 'delivery_note', entityId: null, after: { count: details.length, format } });
  });
  return details;
}

const label = (s: DnDetail['status'], lang: 'ar' | 'en') => STATUS_LABELS[s][lang];
const dayOf = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export async function deliveryNotesWorkbook(notes: DnDetail[], lang: 'ar' | 'en'): Promise<Buffer> {
  const ar = lang === 'ar';
  const wb = new ExcelJS.Workbook();
  const reg = wb.addWorksheet(ar ? 'إشعارات التسليم' : 'Delivery notifications', { views: [{ rightToLeft: ar }] });
  reg.columns = [
    { header: ar ? 'الرقم' : 'Number', key: 'n', width: 18 },
    { header: ar ? 'أمر البيع' : 'Sales order', key: 'o', width: 18 },
    { header: ar ? 'الفاتورة' : 'Invoice', key: 'i', width: 18 },
    { header: ar ? 'العميل' : 'Customer', key: 'c', width: 26 },
    { header: ar ? 'الهاتف' : 'Phone', key: 'p', width: 16 },
    { header: ar ? 'قناة البيع' : 'Channel', key: 'ch', width: 12 },
    { header: ar ? 'المخزن' : 'Warehouse', key: 'w', width: 12 },
    { header: ar ? 'البنود' : 'Lines', key: 'l', width: 8 },
    { header: ar ? 'تاريخ الإصدار' : 'Issue date', key: 'd', width: 14 },
    { header: ar ? 'تاريخ التسليم' : 'Delivery date', key: 'dd', width: 14 },
    { header: ar ? 'الحالة' : 'Status', key: 's', width: 16 },
    { header: ar ? 'ملاحظة' : 'Note', key: 'note', width: 30 },
  ];
  reg.getRow(1).font = { bold: true };
  for (const n of notes) {
    reg.addRow({ n: n.deliveryNoteNumber, o: n.order.orderNumber, i: n.invoice?.invoiceNumber ?? '', c: n.order.customerName ?? '', p: n.order.customerPhone, ch: n.salesChannel, w: n.warehouseCode, l: n.rows.length || n.lines.length, d: dayOf(n.issueDate), dd: dayOf(n.deliveryDate), s: label(n.status, lang), note: n.note ?? '' });
  }
  const lines = wb.addWorksheet(ar ? 'البنود' : 'Lines', { views: [{ rightToLeft: ar }] });
  lines.columns = [
    { header: ar ? 'الرقم' : 'Number', key: 'n', width: 18 },
    { header: 'SKU', key: 'sku', width: 20 },
    { header: ar ? 'المنتج' : 'Product', key: 't', width: 36 },
    { header: ar ? 'المطلوب' : 'Requested', key: 'r', width: 12 },
    { header: ar ? 'المجهّز' : 'Prepared', key: 'p', width: 12 },
    { header: ar ? 'المعدود' : 'Counted', key: 'c', width: 12 },
    { header: ar ? 'المتبقي للتسليم' : 'Pending', key: 'pend', width: 14 },
    { header: ar ? 'ملاحظة' : 'Note', key: 'note', width: 30 },
  ];
  lines.getRow(1).font = { bold: true };
  for (const n of notes) {
    for (const r of n.rows) lines.addRow({ n: n.deliveryNoteNumber, sku: r.sku, t: r.title, r: r.requestedQty, p: r.preparedQty ?? '', c: r.countedQty ?? '', pend: r.pendingQty, note: r.lineNote ?? '' });
  }
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

/** Printable document (HTML, converted to PDF by the caller). Quantities only; prices never appear. */
export function renderDeliveryNoteDocument(notes: DnDetail[], lang: 'ar' | 'en'): string {
  const ar = lang === 'ar';
  const T = (a: string, e: string) => (ar ? a : e);
  const pages = notes.map((n) => {
    const rows = n.rows.length
      ? n.rows.map((r, i) => `<tr><td>${i + 1}</td><td dir="ltr">${esc(r.sku)}</td><td>${esc(r.title)}</td><td class="num">${r.requestedQty}</td><td class="num">${r.countedQty ?? r.preparedQty ?? ''}</td><td>${esc(r.lineNote ?? '')}</td></tr>`).join('')
      : n.lines.map((l, i) => `<tr><td>${i + 1}</td><td dir="ltr">${esc(l.sku)}</td><td>${esc(l.title)}</td><td class="num">${l.qty}</td><td class="num">${l.qty}</td><td></td></tr>`).join('');
    const addr = n.recipient as { recipientName?: string; recipientPhone?: string; details?: string; governorate?: string; area?: string };
    return `<section class="doc"><h1>${esc(T('إشعار تسليم', 'Delivery notification'))} ${esc(n.deliveryNoteNumber)}</h1>
<table class="meta"><tr><td>${esc(T('أمر البيع', 'Sales order'))}</td><td dir="ltr">${esc(n.order.orderNumber)}</td><td>${esc(T('الحالة', 'Status'))}</td><td>${esc(label(n.status, lang))}</td></tr>
<tr><td>${esc(T('العميل', 'Customer'))}</td><td>${esc(n.order.customerName ?? '')} <span dir="ltr">${esc(n.order.customerPhone)}</span></td><td>${esc(T('المخزن', 'Warehouse'))}</td><td>${esc(n.warehouseCode)}</td></tr>
<tr><td>${esc(T('تاريخ الإصدار', 'Issue date'))}</td><td>${esc(dayOf(n.issueDate))}</td><td>${esc(T('تاريخ التسليم', 'Delivery date'))}</td><td>${esc(dayOf(n.deliveryDate))}</td></tr>
<tr><td>${esc(T('العنوان', 'Address'))}</td><td colspan="3">${esc([addr?.governorate, addr?.area, addr?.details].filter(Boolean).join(' - '))}</td></tr></table>
<table class="lines"><thead><tr><th>#</th><th>SKU</th><th>${esc(T('المنتج', 'Product'))}</th><th class="num">${esc(T('المطلوب', 'Requested'))}</th><th class="num">${esc(T('المسلَّم', 'Delivered'))}</th><th>${esc(T('ملاحظة', 'Note'))}</th></tr></thead><tbody>${rows}</tbody></table>
${n.note ? `<p class="note">${esc(T('ملاحظات', 'Notes'))}: ${esc(n.note)}</p>` : ''}
<div class="sign"><span>${esc(T('المستلم', 'Received by'))}: ____________</span><span>${esc(T('المسؤول', 'Prepared by'))}: ____________</span></div></section>`;
  }).join('');
  return `<!doctype html><html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>${DOCUMENT_CSS}
.doc{page-break-after:always}.meta td{padding:4px 6px}.sign{display:flex;justify-content:space-between;margin-top:32px}.num{text-align:${ar ? 'left' : 'right'}}</style></head><body>${pages}</body></html>`;
}
