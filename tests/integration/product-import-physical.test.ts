import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { previewProductImport, commitProductImport } from '@/modules/imports/products-import';
import { actorFor, createSkuFixture, secondManager, STAFF } from '../helpers/fixtures';
import { decideApproval } from '@/modules/sales/approvals';

/** P06: product import carries weight, dimensions and tags for an existing SKU. */
const HEADER = 'SKU,NAME_EN,NAME_AR,MODEL,BRAND,QUALITY,CATEGORY,PHYSICAL_STOCK,WEIGHT_G,LENGTH_MM,WIDTH_MM,HEIGHT_MM,TAGS,EXTRACTED_AT';

describe('product import: physical data and tags (P06)', () => {
  it('stores weight, dimensions and normalized tags from the file for an existing SKU', async () => {
    const fx = await createSkuFixture({ physical: 3 });
    const m = await actorFor(STAFF.manager);
    const csv = [HEADER, `${fx.sku},Physical import,,,,,dev-tshirts,3,250,120,80,40,Summer; Cotton ;summer,2030-01-01T08:00:00Z`].join('\n');
    const preview = await previewProductImport({ buffer: Buffer.from(csv, 'utf8'), filename: 'physical.csv', actorId: m.id });
    expect(preview.batch.status).toBe('PREVIEW_VALID');

    await commitProductImport({ importId: preview.batch.id, actorId: m.id, actorPermissions: m.permissions });
    const checker = await secondManager();
    const reqs = await db.approvalRequest.findMany({ where: { kind: 'STOCK_ADJUST', status: 'PENDING', idempotencyKey: { startsWith: `import-stock:${preview.batch.id}:` } } });
    for (const r of reqs) await decideApproval(checker, { requestId: r.id, approve: true, reason: 'test approval' });

    const sku = await db.sku.findUniqueOrThrow({ where: { sku: fx.sku } });
    expect(sku.weightGrams).toBe(250);
    expect(sku.lengthMm).toBe(120);
    expect(sku.widthMm).toBe(80);
    expect(sku.heightMm).toBe(40);
    expect([...sku.tags].sort()).toEqual(['cotton', 'summer']);
  });
});
