import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createSku, normalizeBarcode, updateSku } from '@/modules/catalog/admin';
import { actorFor, STAFF } from '../helpers/fixtures';

/** Product barcodes (SupplyNest Unified ERP). Synthetic values, unique per run. */

async function category() {
  return db.category.findUniqueOrThrow({ where: { slug: 'dev-tshirts' } });
}

function input(code: string, categoryId: string, barcode: string | null | undefined) {
  return {
    sku: code,
    barcode,
    categoryId,
    nameAr: `صنف ${code}`,
    nameEn: `Barcode ${code}`,
    published: false,
    brandId: null,
    modelId: null,
    qualityId: null,
  };
}

function runCode(prefix: string) {
  return `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();
}

describe('normalizeBarcode', () => {
  it('trims, clears empty values and rejects malformed codes', () => {
    expect(normalizeBarcode('  6291041500213 ')).toBe('6291041500213');
    expect(normalizeBarcode('')).toBeNull();
    expect(normalizeBarcode('   ')).toBeNull();
    expect(normalizeBarcode(undefined)).toBeNull();
    expect(normalizeBarcode(null)).toBeNull();
    expect(() => normalizeBarcode('ab')).toThrow();
    expect(() => normalizeBarcode('has space 1')).toThrow();
    expect(() => normalizeBarcode('-leading')).toThrow();
  });
});

describe('product barcodes: persistence and uniqueness', () => {
  it('stores a barcode on create and records it in the audit trail', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    const code = runCode('BC');
    const barcode = `BC${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const created = await createSku(a.id, input(code, cat.id, barcode), '10.9.9.1');
    const row = await db.sku.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.barcode).toBe(barcode);
    const audit = await db.auditLog.findFirst({ where: { entityType: 'sku', entityId: created.id, action: 'sku.create' } });
    expect(audit?.after).toMatchObject({ sku: code, barcode });
  });

  it('rejects a second SKU that reuses an assigned barcode with a typed CONFLICT', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    const barcode = `DUP${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    await createSku(a.id, input(runCode('BD'), cat.id, barcode), '10.9.9.2');
    await expect(createSku(a.id, input(runCode('BE'), cat.id, barcode), '10.9.9.2')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('updates, reassigns and clears barcodes; conflicts with another SKU are refused', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    const first = await createSku(a.id, input(runCode('BF'), cat.id, null), '10.9.9.3');
    const second = await createSku(a.id, input(runCode('BG'), cat.id, null), '10.9.9.3');
    const code = `UP${randomUUID().replace(/-/g, '').slice(0, 10)}`;

    await updateSku(a.id, first.id, { barcode: code }, '10.9.9.3');
    expect((await db.sku.findUniqueOrThrow({ where: { id: first.id } })).barcode).toBe(code);

    // Same barcode on the same SKU is not a conflict; on another SKU it is.
    await updateSku(a.id, first.id, { barcode: code }, '10.9.9.3');
    await expect(updateSku(a.id, second.id, { barcode: code }, '10.9.9.3')).rejects.toMatchObject({ code: 'CONFLICT' });

    // An empty value clears the barcode and frees it for reuse.
    await updateSku(a.id, first.id, { barcode: '' }, '10.9.9.3');
    expect((await db.sku.findUniqueOrThrow({ where: { id: first.id } })).barcode).toBeNull();
    await updateSku(a.id, second.id, { barcode: code }, '10.9.9.3');
    expect((await db.sku.findUniqueOrThrow({ where: { id: second.id } })).barcode).toBe(code);
  });

  it('refuses a malformed barcode with a validation error and stores nothing', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    const code = runCode('BH');
    await expect(createSku(a.id, input(code, cat.id, 'x y'), '10.9.9.4')).rejects.toBeDefined();
    expect(await db.sku.findUnique({ where: { sku: code } })).toBeNull();
  });
});
