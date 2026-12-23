import ExcelJS from 'exceljs';
import type { DocLang, QuotationForDoc } from './quotation-document';

/** Excel workbook for selected quotations. Two sheets: header rows and line rows. No stock levels, no internal notes. */

const H = {
  ar: {
    sheet1: 'عروض الأسعار',
    sheet2: 'البنود',
    cols1: ['الرقم', 'الحالة', 'العميل', 'الهاتف', 'تاريخ الإصدار', 'صالح حتى', 'عدد البنود', 'المجموع', 'العملة', 'الفرع'],
    cols2: ['الرقم', 'الرمز', 'الصنف', 'الكمية', 'السعر المعتمد', 'الخصم %', 'سعر الوحدة بعد الخصم', 'الإجمالي', 'ملاحظة'],
    branch: 'الرئيسي (مؤقت)',
  },
  en: {
    sheet1: 'Quotations',
    sheet2: 'Lines',
    cols1: ['Quotation no.', 'Status', 'Customer', 'Phone', 'Issue date', 'Valid until', 'Lines', 'Subtotal', 'Currency', 'Branch'],
    cols2: ['Quotation no.', 'SKU', 'Item', 'Qty', 'Approved list price', 'Discount %', 'Unit price after discount', 'Line total', 'Note'],
    branch: 'Main (temporary)',
  },
} as const;

const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export async function quotationsWorkbook(quotations: QuotationForDoc[], lang: DocLang): Promise<Buffer> {
  const t = H[lang];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SupplyNest';
  wb.created = new Date();
  const s1 = wb.addWorksheet(t.sheet1, { views: [{ rightToLeft: lang === 'ar', state: 'frozen', ySplit: 1 }] });
  const s2 = wb.addWorksheet(t.sheet2, { views: [{ rightToLeft: lang === 'ar', state: 'frozen', ySplit: 1 }] });

  s1.columns = t.cols1.map((h) => ({ header: h, key: h, width: 18 }));
  for (const q of quotations) {
    s1.addRow([
      q.quotationNumber,
      q.status,
      q.customerName ?? '',
      q.customerPhone,
      day(q.issueDate),
      day(q.validUntil),
      q.items.length,
      Number(q.subtotal),
      q.currency,
      t.branch,
    ]);
  }

  s2.columns = t.cols2.map((h) => ({ header: h, key: h, width: 18 }));
  s2.getColumn(3).width = 36;
  for (const q of quotations) {
    for (const i of q.items) {
      s2.addRow([q.quotationNumber, i.sku, i.title, i.qty, Number(i.listUnitPrice), i.discountPct / 100, Number(i.unitPrice), Number(i.lineTotal), i.note ?? '']);
    }
  }

  for (const ws of [s1, s2]) {
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F6B5C' } };
    header.alignment = { vertical: 'middle', horizontal: lang === 'ar' ? 'right' : 'left' };
  }
  for (const col of ['H']) s1.getColumn(col).numFmt = '#,##0';
  for (const col of ['E', 'G', 'H']) s2.getColumn(col).numFmt = '#,##0';
  s2.getColumn('F').numFmt = '0%';
  s2.getColumn('D').numFmt = '#,##0';

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
