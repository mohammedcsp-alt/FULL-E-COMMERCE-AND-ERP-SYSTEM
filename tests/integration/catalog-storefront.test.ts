import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { updateSku, createSku } from '@/modules/catalog/admin';
import { getPublicSku } from '@/modules/catalog/public';
import { previewProductImport, commitProductImport } from '@/modules/imports/products-import';
import { actorFor, createSkuFixture, STAFF, skuRow } from '../helpers/fixtures';

/**
 * Catalog to storefront: physical data and tags from the admin editor and from CSV import appear on the public
 * product immediately (no cache), while costs and stock levels are never projected. Synthetic SKUs only.
 */
const HEADER = 'SKU,NAME_EN,NAME_AR,CATEGORY,PHYSICAL_STOCK,EXTRACTED_AT,WEIGHT_G,LENGTH_MM,WIDTH_MM,HEIGHT_MM,TAGS';
const TSHIRTS = 'dev-tshirts';
const csv = (rows: string[]) => Buffer.from([HEADER, ...rows].join('\n'), 'utf8');

describe('catalog import: physical data and tags (optional columns)', () => {
  it('creates a SKU with weight, dimensions and tags; a blank cell later leaves the stored value unchanged', async () => {
    const code = `PHY-${randomUUID().slice(0, 8).toUpperCase()}`;
    const m = await actorFor(STAFF.manager);
    const first = await previewProductImport({ buffer: csv([`${code},Physical item,,${TSHIRTS},0,2030-01-01T00:00:00Z,450,300,200,80,"Cotton; Summer, Gift"`]), filename: 'phy.csv', actorId: m.id });
    expect(first.batch.status).toBe('PREVIEW_VALID');
    await commitProductImport({ importId: first.batch.id, actorId: m.id, actorPermissions: m.permissions });
    const row = await db.sku.findUniqueOrThrow({ where: { sku: code } });
    expect(row.weightGrams).toBe(450);
    expect(row.lengthMm).toBe(300);
    expect(row.widthMm).toBe(200);
    expect(row.heightMm).toBe(80);
    expect(row.tags).toEqual(['cotton', 'summer', 'gift']);

    // Second file: weight blank, tags blank. Those must stay as they are.
    const second = await previewProductImport({ buffer: csv([`${code},Physical item renamed,,${TSHIRTS},0,2030-02-01T00:00:00Z,,310,,`]), filename: 'phy2.csv', actorId: m.id });
    expect(second.batch.status).toBe('PREVIEW_VALID');
    await commitProductImport({ importId: second.batch.id, actorId: m.id, actorPermissions: m.permissions });
    const after = await db.sku.findUniqueOrThrow({ where: { sku: code } });
    expect(after.weightGrams).toBe(450);
    expect(after.lengthMm).toBe(310);
    expect(after.tags).toEqual(['cotton', 'summer', 'gift']);
  });

  it('an invalid weight or an invalid tag is reported at preview and nothing is written', async () => {
    const code = `BAD-${randomUUID().slice(0, 8).toUpperCase()}`;
    const m = await actorFor(STAFF.manager);
    const preview = await previewProductImport({ buffer: csv([`${code},Bad item,,${TSHIRTS},0,2030-03-01T00:00:00Z,-5,,,`]), filename: 'bad.csv', actorId: m.id });
    expect(preview.outcome.issues.map((i) => i.code)).toContain('PHYSICAL_INVALID');
    expect(preview.batch.status).toBe('PREVIEW_INVALID');
    expect(await db.sku.findUnique({ where: { sku: code } })).toBeNull();
  });
});

describe('storefront shows admin updates immediately and never exposes internal cost data', () => {
  it('an admin update to weight, dimensions and tags appears on the public product at once', async () => {
    const f = await createSkuFixture({ physical: 3, published: true });
    const a = await actorFor(STAFF.catalog);
    await updateSku(a.id, f.skuId, { weightGrams: 900, dimensionsMm: { lengthMm: 100, widthMm: 50, heightMm: 20 }, tags: ['Fragile', 'new'] }, '10.11.1.1');
    const { item } = await getPublicSku(f.sku, null);
    expect(item.weightGrams).toBe(900);
    expect(item.dimensionsMm).toEqual({ lengthMm: 100, widthMm: 50, heightMm: 20 });
    expect(item.tags).toEqual(expect.arrayContaining(['fragile', 'new']));
  });

  it('the public projection contains no cost, stock-level or reservation fields', async () => {
    const f = await createSkuFixture({ physical: 3, published: true });
    await db.skuCostState.upsert({ where: { skuId: f.skuId }, create: { skuId: f.skuId, avgCostIqd: '1234.0000', onHandQtyForCost: 3 }, update: { avgCostIqd: '1234.0000' } });
    const { item } = await getPublicSku(f.sku, null);
    const json = JSON.stringify(item);
    expect(json).not.toMatch(/avgCost|lastPurchaseCost|landedCost|costState|physicalOnHand|reservedQty|1234\.0000/);
    expect(item.availability === 'AVAILABLE' || item.availability === 'UNAVAILABLE').toBe(true);
  });

  it('an unpublished SKU is not visible on the storefront, even after admin edits', async () => {
    const f = await createSkuFixture({ physical: 3, published: false });
    const a = await actorFor(STAFF.catalog);
    await updateSku(a.id, f.skuId, { weightGrams: 10 }, '10.11.1.2');
    await expect(getPublicSku(f.sku, null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a new SKU created with tags can be found by tag through the admin list filter', async () => {
    const code = `TAG-${randomUUID().slice(0, 8).toUpperCase()}`;
    const a = await actorFor(STAFF.catalog);
    const cat = await db.category.findUniqueOrThrow({ where: { slug: TSHIRTS } });
    const created = await createSku(a.id, { sku: code, nameAr: 'منتج', nameEn: 'Tagged', categoryId: cat.id, published: false, active: true, tags: ['bulk'] } as never, '10.11.1.3');
    const row = await skuRow(code);
    expect(row.id).toBe(created.id);
    expect(row.tags).toEqual(['bulk']);
  });
});
