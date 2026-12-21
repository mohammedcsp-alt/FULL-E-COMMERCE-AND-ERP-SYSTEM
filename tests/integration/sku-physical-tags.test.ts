import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createSku, normalizeTags, updateSku } from '@/modules/catalog/admin';
import { actorFor, STAFF } from '../helpers/fixtures';

/** SKU weight, dimensions and tags. Synthetic SKUs, unique per run. */
async function category() {
  return db.category.findUniqueOrThrow({ where: { slug: 'dev-tshirts' } });
}

function code(prefix: string) {
  return `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();
}

describe('normalizeTags', () => {
  it('lowercases, trims, de-duplicates and accepts Arabic; rejects spaces and too many tags', () => {
    expect(normalizeTags([' Summer ', 'summer', 'جديد', 'new_2026'])).toEqual(['summer', 'جديد', 'new_2026']);
    expect(normalizeTags(null)).toEqual([]);
    expect(() => normalizeTags(['two words'])).toThrow();
    expect(() => normalizeTags(Array.from({ length: 21 }, (_, i) => `t${i}`))).toThrow();
  });
});

describe('SKU physical data and tags', () => {
  it('stores weight, dimensions and normalized tags on create', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    const sku = await createSku(a.id, {
      sku: code('PH'),
      categoryId: cat.id,
      nameAr: 'وزن',
      nameEn: 'Physical',
      weightGrams: 350,
      dimensionsMm: { lengthMm: 200, widthMm: 150, heightMm: 40 },
      tags: ['Featured', 'جديد'],
    });
    const row = await db.sku.findUniqueOrThrow({ where: { id: sku.id } });
    expect(row).toMatchObject({ weightGrams: 350, lengthMm: 200, widthMm: 150, heightMm: 40 });
    expect(row.tags).toEqual(['featured', 'جديد']);
  });

  it('a partial update changes only the supplied fields', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    const sku = await createSku(a.id, {
      sku: code('PU'),
      categoryId: cat.id,
      nameAr: 'تحديث',
      nameEn: 'Partial update',
      weightGrams: 100,
      dimensionsMm: { lengthMm: 10, widthMm: 20, heightMm: 30 },
      tags: ['a'],
    });
    await updateSku(a.id, sku.id, { weightGrams: 120 }, '10.6.6.1');
    let row = await db.sku.findUniqueOrThrow({ where: { id: sku.id } });
    expect(row).toMatchObject({ weightGrams: 120, lengthMm: 10, widthMm: 20, heightMm: 30 });
    expect(row.tags).toEqual(['a']);

    await updateSku(a.id, sku.id, { tags: [] }, '10.6.6.1');
    await updateSku(a.id, sku.id, { dimensionsMm: { lengthMm: null, widthMm: null, heightMm: null } }, '10.6.6.1');
    row = await db.sku.findUniqueOrThrow({ where: { id: sku.id } });
    expect(row).toMatchObject({ weightGrams: 120, lengthMm: null, widthMm: null, heightMm: null });
    expect(row.tags).toEqual([]);
  });

  it('refuses zero or out-of-range physical values', async () => {
    const a = await actorFor(STAFF.catalog);
    const cat = await category();
    await expect(createSku(a.id, { sku: code('PZ'), categoryId: cat.id, nameAr: 'x', nameEn: 'x', weightGrams: 0 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(createSku(a.id, { sku: code('PY'), categoryId: cat.id, nameAr: 'x', nameEn: 'x', dimensionsMm: { lengthMm: 100001, widthMm: null, heightMm: null } })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
