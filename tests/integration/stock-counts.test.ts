import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { decideApproval } from '@/modules/sales/approvals';
import { closeStockCount, getStockCount, openStockCount, recordCounts } from '@/modules/inventory/counts';
import { createSkuFixture, actorFor, STAFF } from '../helpers/fixtures';

/**
 * Stock count sessions with maker-checker variance approval. Opener = inventory operator, counter and checker = manager.
 * Synthetic SKUs only, uniquely named per run.
 */
async function physical(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).physicalOnHand;
}

describe('stock counts: open, count, close, approve', () => {
  it('variance is applied as a delta only after a different checker approves', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const opener = await actorFor(STAFF.inventory);
    const counter = await actorFor(STAFF.manager);
    const count = await openStockCount(opener, { skuCodes: [f.sku] }, '10.8.8.1');
    const line = await db.stockCountLine.findFirstOrThrow({ where: { countId: count.id } });
    expect(line.expectedQty).toBe(10);

    await recordCounts(counter, count.id, [{ skuCode: f.sku, countedQty: 7 }], '10.8.8.2');
    const closed = await closeStockCount(opener, count.id, '10.8.8.3');
    expect(closed.variances).toBe(1);
    expect(closed.approvalRequestId).toBeTruthy();
    expect(await physical(f.skuId)).toBe(10); // nothing applied before approval

    const result = await decideApproval(counter, { requestId: closed.approvalRequestId!, approve: true, reason: 'verified recount' });
    expect(result.status).toBe('APPROVED');
    expect(await physical(f.skuId)).toBe(7);

    const movement = await db.inventoryMovement.findFirstOrThrow({ where: { skuId: f.skuId, note: { contains: count.code } } });
    expect(movement.qtyDelta).toBe(-3);
    expect(movement.movementType).toBe('MANUAL_ADJUST');
    const detail = await getStockCount(count.id);
    expect(detail?.status).toBe('CLOSED');
    expect(detail?.lines[0]?.adjustedAt).not.toBeNull();
  });

  it('refuses counts by the session opener and closing with uncounted lines', async () => {
    const f = await createSkuFixture({ physical: 4 });
    const opener = await actorFor(STAFF.inventory);
    const count = await openStockCount(opener, { skuCodes: [f.sku] }, '10.8.8.4');
    await expect(recordCounts(opener, count.id, [{ skuCode: f.sku, countedQty: 4 }], '10.8.8.4')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(closeStockCount(opener, count.id, '10.8.8.4')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('closing with no variance needs no approval; a rejected variance leaves stock unchanged', async () => {
    const same = await createSkuFixture({ physical: 5 });
    const opener = await actorFor(STAFF.inventory);
    const manager = await actorFor(STAFF.manager);
    const c1 = await openStockCount(opener, { skuCodes: [same.sku] }, '10.8.8.5');
    await recordCounts(manager, c1.id, [{ skuCode: same.sku, countedQty: 5 }], '10.8.8.5');
    const r1 = await closeStockCount(opener, c1.id, '10.8.8.5');
    expect(r1).toMatchObject({ status: 'CLOSED', approvalRequestId: null, variances: 0 });

    const diff = await createSkuFixture({ physical: 9 });
    const c2 = await openStockCount(opener, { skuCodes: [diff.sku] }, '10.8.8.6');
    await recordCounts(manager, c2.id, [{ skuCode: diff.sku, countedQty: 2 }], '10.8.8.6');
    const r2 = await closeStockCount(opener, c2.id, '10.8.8.6');
    await decideApproval(manager, { requestId: r2.approvalRequestId!, approve: false, reason: 'recount needed' });
    expect(await physical(diff.skuId)).toBe(9);
  });

  it('the maker cannot decide their own variance request', async () => {
    const f = await createSkuFixture({ physical: 3 });
    const manager = await actorFor(STAFF.manager);
    const count = await openStockCount(manager, { skuCodes: [f.sku] }, '10.8.8.7');
    await recordCounts(await actorFor(STAFF.inventory), count.id, [{ skuCode: f.sku, countedQty: 1 }], '10.8.8.7');
    const closed = await closeStockCount(manager, count.id, '10.8.8.7');
    await expect(decideApproval(manager, { requestId: closed.approvalRequestId!, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await physical(f.skuId)).toBe(3);
  });

  it('two simultaneous approvals of the same variance apply it exactly once', async () => {
    const f = await createSkuFixture({ physical: 20 });
    const opener = await actorFor(STAFF.inventory);
    const manager = await actorFor(STAFF.manager);
    const count = await openStockCount(opener, { skuCodes: [f.sku] }, '10.8.8.8');
    await recordCounts(manager, count.id, [{ skuCode: f.sku, countedQty: 15 }], '10.8.8.8');
    const closed = await closeStockCount(opener, count.id, '10.8.8.8');
    const results = await Promise.allSettled([
      decideApproval(manager, { requestId: closed.approvalRequestId!, approve: true, reason: 'a' }),
      decideApproval(manager, { requestId: closed.approvalRequestId!, approve: true, reason: 'b' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await physical(f.skuId)).toBe(15);
    const moves = await db.inventoryMovement.count({ where: { skuId: f.skuId, note: { contains: count.code } } });
    expect(moves).toBe(1);
  });
});
