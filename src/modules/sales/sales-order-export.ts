import ExcelJS from 'exceljs';
import type { DocLang } from './quotation-document';
import type { SalesOrderForDoc } from './sales-orders';

/** Excel workbook for sales orders. Two sheets: headers and lines. No stock levels, no internal notes. */

const H = {
  ar: {
    s1: 'أوامر البيع', s2: 'البنود',
    c1: ['الرقم', 'الحالة', 'العميل', 'الهاتف', 'تاريخ الإصدار', 'تاريخ التسليم', 'قناة البيع', 'عدد البنود', 'المجموع', 'العملة'],
    c2: ['الرقم', 'الرمز', 'الصنف', 'الكمية', 'سعر الوحدة', 'إجمالي السطر', 'ملاحظة'],
  },
  en: {
    s1: 'Sales orders', s2: 'Lines',
    c1: ['Order no.', 'Status', 'Customer', 'Phone', 'Issue date', 'Delivery date', 'Channel', 'Lines', 'Total', 'Currency'],
    c2: ['Order no.', 'SKU', 'Item', 'Qty', 'Unit price', 'Line total', 'Note'],
  },
} as const;

const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export async function salesOrdersWorkbook(orders: SalesOrderForDoc[], lang: DocLang): Promise<Buffer> {
  const t = H[lang];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SupplyNest';
  wb.created = new Date();
  const views = [{ rightToLeft: lang === 'ar', state: 'frozen' as const, ySplit: 1 }];
  const s1 = wb.addWorksheet(t.s1, { views });
  const s2 = wb.addWorksheet(t.s2, { views });
  s1.columns = t.c1.map((h) => ({ header: h, key: h, width: 18 }));
  for (const o of orders) {
    s1.addRow([o.orderNumber, o.status, o.customerName ?? '', o.customerPhone, day(o.issueDate), day(o.deliveryDate), o.salesChannel, o.items.length, Number(o.totalCod), o.currency]);
  }
  s2.columns = t.c2.map((h) => ({ header: h, key: h, width: 18 }));
  s2.getColumn(3).width = 36;
  for (const o of orders) {
    for (const i of o.items) s2.addRow([o.orderNumber, i.sku, i.title, i.qty, Number(i.unitPrice), Number(i.lineTotal), i.note ?? '']);
  }
  for (const ws of [s1, s2]) {
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F6B5C' } };
    header.alignment = { vertical: 'middle', horizontal: lang === 'ar' ? 'right' : 'left' };
  }
  s1.getColumn('I').numFmt = '#,##0';
  for (const col of ['E', 'F']) s2.getColumn(col).numFmt = '#,##0';
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
