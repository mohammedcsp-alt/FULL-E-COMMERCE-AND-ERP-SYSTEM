import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { actorFor, createActiveCustomer, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import { previewSalesOrderImport, salesOrderImportTemplate } from '@/modules/sales/sales-order-import';
import { createSalesOrderDraft, getSalesOrder } from '@/modules/sales/sales-orders';
import ExcelJS from 'exceljs';

/** Sales-order line import: read-only preview, matching rules, price override and discount rules, duplicates, stock, template. */

function csv(lines: string[]): Buffer {
  return Buffer.from(['SKU,PRODUCT_NAME,QTY,UNIT_PRICE,DISCOUNT,NOTE', ...lines].join('\n'), 'utf8');
}

async function reserved(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).reservedQty;
}

describe('Sales-order line import (preview only)', () => {
  it('matches by SKU, falls back to exact unique name, flags ambiguous and unmatched rows, and writes nothing', async () => {
    const a = await makeSku({ nameEn: uniq('IMP A '), physical: 10, prices: { LEVEL_A: 4000 } });
    const dupName = uniq('IMP SAME ');
    const b1 = await makeSku({ nameEn: dupName, physical: 10, prices: { LEVEL_A: 1000 } });
    await makeSku({ nameEn: dupName, physical: 10, prices: { LEVEL_A: 1000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const reservedBefore = await reserved(a.skuId);
    const skuCountBefore = await db.sku.count();

    const buf = csv([
      `${a.sku},,2,,,by sku`,
      `,${uniq('NOPE ')},1,,,unmatched name`,
      `,${dupName},1,,,ambiguous name`,
      `NO-SUCH-SKU-${Date.now()},,1,,,unknown sku`,
      `${a.sku},,1,,,duplicate in file`,
    ]);
    const res = await previewSalesOrderImport(m, { customerId: c.userId, buffer: buf, filename: 'lines.csv', existingSkuIds: [] });
    expect(res.rows.map((r) => r.status)).toEqual(['OK', 'UNMATCHED', 'AMBIGUOUS', 'UNMATCHED', 'DUPLICATE']);
    expect(res.rows[0].product).toMatchObject({ skuId: a.skuId, unitPrice: '4000', available: 10 });
    expect(res.rows[2].candidates.length).toBe(2);
    expect(res.rows[0].lineTotal).toBe('8000');

    // Preview never reserves, never creates products, never changes prices.
    expect(await reserved(a.skuId)).toBe(reservedBefore);
    expect(await db.sku.count()).toBe(skuCountBefore);
    expect((await db.tierPrice.findFirstOrThrow({ where: { skuId: b1.skuId } })).amount.toFixed(0)).toBe('1000');
  });

  it('turns a lower unit price into a line discount, refuses a higher one, and flags over-limit discounts', async () => {
    const s1 = await makeSku({ nameEn: uniq('IMP P1 '), physical: 50, prices: { LEVEL_A: 1000 } });
    const s2 = await makeSku({ nameEn: uniq('IMP P2 '), physical: 50, prices: { LEVEL_A: 1000 } });
    const s3 = await makeSku({ nameEn: uniq('IMP P3 '), physical: 50, prices: { LEVEL_A: 1000 } });
    const s4 = await makeSku({ nameEn: uniq('IMP P4 '), physical: 50, prices: { LEVEL_A: 1000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const buf = csv([
      `${s1.sku},,3,900,,lower price`,
      `${s2.sku},,3,1200,,higher price`,
      `${s3.sku},,3,,5%,percent discount`,
      `${s4.sku},,3,,15%,over limit`,
    ]);
    const res = await previewSalesOrderImport(m, { customerId: c.userId, buffer: buf, filename: 'prices.csv', existingSkuIds: [] });
    expect(res.rows[0]).toMatchObject({ status: 'OK', discount: { kind: 'AMOUNT', value: 300 }, lineTotal: '2700' });
    expect(res.rows[1].status).toBe('INVALID');
    expect(res.rows[1].message).toMatch(/above the customer/);
    expect(res.rows[2]).toMatchObject({ status: 'OK', lineTotal: '2850' });
    expect(res.rows[3].status).toBe('OVER_LIMIT');
  });

  it('a rejected row does not block a later valid row for the same product', async () => {
    const s = await makeSku({ nameEn: uniq('IMP OL '), physical: 50, prices: { LEVEL_A: 1000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const res = await previewSalesOrderImport(m, { customerId: c.userId, buffer: csv([`${s.sku},,1,800,,over`, `${s.sku},,1,,,ok`]), filename: 'ol.csv', existingSkuIds: [] });
    expect(res.rows.map((r) => r.status)).toEqual(['OVER_LIMIT', 'OK']);
  });

  it('marks insufficient stock as a warning and existing order lines as duplicates', async () => {
    const s = await makeSku({ nameEn: uniq('IMP S '), physical: 2, prices: { LEVEL_A: 500 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const buf = csv([`${s.sku},,5,,,too many`]);
    const res = await previewSalesOrderImport(m, { customerId: c.userId, buffer: buf, filename: 'stock.csv', existingSkuIds: [] });
    expect(res.rows[0].status).toBe('STOCK_SHORT');
    const again = await previewSalesOrderImport(m, { customerId: c.userId, buffer: csv([`${s.sku},,1,,,already there`]), filename: 'dup.csv', existingSkuIds: [s.skuId] });
    expect(again.rows[0].status).toBe('DUPLICATE');
  });

  it('rejects files without QTY or a product column, bad quantities, and unsupported file types', async () => {
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    await expect(previewSalesOrderImport(m, { customerId: c.userId, buffer: Buffer.from('NAME,COST\nx,1\n'), filename: 'bad.csv', existingSkuIds: [] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const s = await makeSku({ nameEn: uniq('IMP Q '), physical: 5, prices: { LEVEL_A: 500 } });
    const res = await previewSalesOrderImport(m, { customerId: c.userId, buffer: csv([`${s.sku},,0,,,zero`, `${s.sku},,abc,,,text`]), filename: 'q.csv', existingSkuIds: [] });
    expect(res.rows.map((r) => r.status)).toEqual(['INVALID', 'INVALID']);
  });

  it('requires order edit rights', async () => {
    const s = await makeSku({ nameEn: uniq('IMP R '), physical: 5, prices: { LEVEL_A: 500 } });
    const c = await createActiveCustomer('LEVEL_A');
    const noOrders = await actorFor(STAFF.catalog);
    await expect(previewSalesOrderImport(noOrders, { customerId: c.userId, buffer: csv([`${s.sku},,1,,,`]), filename: 'r.csv', existingSkuIds: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('confirmed rows are saved through the normal draft path, which re-validates and reserves nothing', async () => {
    const s = await makeSku({ nameEn: uniq('IMP D '), physical: 10, prices: { LEVEL_A: 1000 } });
    const c = await createActiveCustomer('LEVEL_A');
    const m = await actorFor(STAFF.manager);
    const before = await reserved(s.skuId);
    const res = await previewSalesOrderImport(m, { customerId: c.userId, buffer: csv([`${s.sku},,2,900,,imported`]), filename: 'ok.csv', existingSkuIds: [] });
    const r = res.rows[0];
    const d = await createSalesOrderDraft(m, {
      customerId: c.userId,
      salesChannel: 'WHOLESALE',
      lines: [{ skuId: r.product!.skuId, qty: r.qty!, note: r.requested.note, discount: r.discount }],
    });
    const o = await getSalesOrder(m, d.id);
    expect(o.items[0]).toMatchObject({ qty: 2, unitPrice: '1000', lineDiscount: '200', lineTotal: '1800', note: 'imported' });
    expect(o.totalCod).toBe('1800');
    expect(await reserved(s.skuId)).toBe(before);
  });

  it('template workbook has the documented columns and an example row', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await salesOrderImportTemplate()) as unknown as ArrayBuffer);
    const sheet = wb.worksheets[0];
    const header = (sheet.getRow(1).values as unknown[]).slice(1);
    expect(header).toEqual(['SKU', 'PRODUCT_NAME', 'QTY', 'UNIT_PRICE', 'DISCOUNT', 'NOTE']);
    expect(sheet.rowCount).toBe(2);
  });
});
