import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { decideApproval } from '@/modules/sales/approvals';
import { requestStockAdjustment } from '@/modules/inventory/stock-adjust';
import { actorFor, createActiveCustomer, createSkuFixture, placeTestOrder, secondManager, STAFF } from '../helpers/fixtures';

/**
 * Stock adjustments are maker-checker for every change. Maker = inventory operator, checker = manager (or a second
 * manager when a distinct approver with the full permission set is needed). Synthetic SKUs only.
 */
async function physical(skuId: string) {
  return (await db.inventoryBalance.findUniqueOrThrow({ where: { skuId } })).physicalOnHand;
}

async function setAverage(skuId: string, avg: string, qty: number) {
  await db.skuCostState.upsert({
    where: { skuId },
    create: { skuId, avgCostIqd: avg, onHandQtyForCost: qty },
    update: { avgCostIqd: avg, onHandQtyForCost: qty },
  });
}

describe('stock adjustments: maker-checker on every change', () => {
  it('a request moves no stock, writes no movement and no valuation row', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const maker = await actorFor(STAFF.inventory);
    const { approvalRequestId } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -2, reason: 'small shrink' });
    expect(await physical(f.skuId)).toBe(10);
    expect(await db.stockAdjustment.count({ where: { skuId: f.skuId } })).toBe(0);
    expect(await db.inventoryMovement.count({ where: { skuId: f.skuId, movementType: 'MANUAL_ADJUST' } })).toBe(0);
    const req = await db.approvalRequest.findUniqueOrThrow({ where: { id: approvalRequestId } });
    expect(req.kind).toBe('STOCK_ADJUST');
    expect(req.status).toBe('PENDING');
  });

  it('the maker cannot approve their own request, even with approval rights', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const manager = await actorFor(STAFF.manager);
    const { approvalRequestId } = await requestStockAdjustment(manager, f.skuId, { mode: 'DELTA', value: 1, reason: 'found one' });
    await expect(decideApproval(manager, { requestId: approvalRequestId, approve: true, reason: 'self' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await physical(f.skuId)).toBe(10);
  });

  it('an operator without approval.decide cannot approve, even for a different maker', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const maker = await secondManager();
    const clerk = await actorFor(STAFF.inventory);
    const { approvalRequestId } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: 2, reason: 'recount gain' });
    await expect(decideApproval(clerk, { requestId: approvalRequestId, approve: true, reason: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await physical(f.skuId)).toBe(10);
  });

  it('approval applies the change, keeps the moving average, and records the value impact', async () => {
    const f = await createSkuFixture({ physical: 10 });
    await setAverage(f.skuId, '1500.0000', 10);
    const maker = await actorFor(STAFF.inventory);
    const checker = await actorFor(STAFF.manager);
    const { approvalRequestId } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -2, reason: 'damaged in storage' });
    const result = await decideApproval(checker, { requestId: approvalRequestId, approve: true, reason: 'verified' });
    expect(result.status).toBe('APPROVED');
    expect(await physical(f.skuId)).toBe(8);

    const adj = await db.stockAdjustment.findUniqueOrThrow({ where: { approvalRequestId_skuId: { approvalRequestId, skuId: f.skuId } } });
    expect(adj.qtyDelta).toBe(-2);
    expect(adj.physicalBefore).toBe(10);
    expect(adj.physicalAfter).toBe(8);
    expect(adj.makerId).toBe(maker.id);
    expect(adj.checkerId).toBe(checker.id);
    expect(adj.valueImpactIqd.toFixed(4)).toBe('-3000.0000');

    const cost = await db.skuCostState.findUniqueOrThrow({ where: { skuId: f.skuId } });
    expect(cost.avgCostIqd.toFixed(4)).toBe('1500.0000'); // average unchanged
    expect(cost.onHandQtyForCost).toBe(8);
    expect(await db.inventoryMovement.count({ where: { skuId: f.skuId, movementType: 'MANUAL_ADJUST' } })).toBe(1);
  });

  it('a rejected request changes nothing', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const maker = await actorFor(STAFF.inventory);
    const checker = await actorFor(STAFF.manager);
    const { approvalRequestId } = await requestStockAdjustment(maker, f.skuId, { mode: 'SET', value: 0, reason: 'write off all' });
    const result = await decideApproval(checker, { requestId: approvalRequestId, approve: false, reason: 'recount first' });
    expect(result.status).toBe('REJECTED');
    expect(await physical(f.skuId)).toBe(10);
    expect(await db.stockAdjustment.count({ where: { skuId: f.skuId } })).toBe(0);
  });

  it('impossible requests are refused at request time (negative, below reserved)', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const maker = await actorFor(STAFF.inventory);
    await expect(requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -11, reason: 'too much' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await db.approvalRequest.count({ where: { kind: 'STOCK_ADJUST', subjectId: f.skuId } })).toBe(0);
  });

  it('reserved stock is protected: a request below live reservations is refused, even after headroom is consumed', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const customer = await createActiveCustomer('LEVEL_A');
    await placeTestOrder(customer, [{ sku: f.sku, qty: 6 }]);
    const maker = await actorFor(STAFF.inventory);
    const checker = await actorFor(STAFF.manager);
    await expect(requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -5, reason: 'shrink' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    // Valid when requested (10-3=7 >= 6 reserved). A later approved gain is not enough to stop approval-time refusal:
    const { approvalRequestId: loss } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -3, reason: 'shrink' });
    const { approvalRequestId: gain } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -2, reason: 'second shrink' });
    await decideApproval(checker, { requestId: gain, approve: true, reason: 'ok' }); // 10 -> 8
    await expect(decideApproval(checker, { requestId: loss, approve: true, reason: 'ok' })).rejects.toMatchObject({ code: 'CONFLICT' }); // 8-3=5 < 6
    expect(await physical(f.skuId)).toBe(8);
    expect((await db.approvalRequest.findUniqueOrThrow({ where: { id: loss } })).status).toBe('PENDING');
  });

  it('a request that becomes invalid before approval is refused at approval and stays pending', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const maker = await actorFor(STAFF.inventory);
    const checker = await actorFor(STAFF.manager);
    const { approvalRequestId: first } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -8, reason: 'pending loss' });
    const { approvalRequestId: second } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -5, reason: 'second loss' });
    await decideApproval(checker, { requestId: second, approve: true, reason: 'first wins' }); // 10 -> 5
    await expect(decideApproval(checker, { requestId: first, approve: true, reason: 'now invalid' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await physical(f.skuId)).toBe(5);
    expect((await db.approvalRequest.findUniqueOrThrow({ where: { id: first } })).status).toBe('PENDING');
  });

  it('concurrent approvals never produce negative stock: exactly one of two competing losses applies', async () => {
    const f = await createSkuFixture({ physical: 4 });
    const maker = await actorFor(STAFF.inventory);
    const checker = await actorFor(STAFF.manager);
    const a = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -3, reason: 'loss A' });
    const b = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: -3, reason: 'loss B' });
    const settled = await Promise.allSettled([
      decideApproval(checker, { requestId: a.approvalRequestId, approve: true, reason: 'ok' }),
      decideApproval(checker, { requestId: b.approvalRequestId, approve: true, reason: 'ok' }),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((s) => s.status === 'rejected')).toHaveLength(1);
    expect(await physical(f.skuId)).toBe(1);
    expect(await db.stockAdjustment.count({ where: { skuId: f.skuId } })).toBe(1);
  });

  it('a repeated decision on the same request applies once', async () => {
    const f = await createSkuFixture({ physical: 10 });
    const maker = await actorFor(STAFF.inventory);
    const checker = await actorFor(STAFF.manager);
    const { approvalRequestId } = await requestStockAdjustment(maker, f.skuId, { mode: 'DELTA', value: 3, reason: 'gain' });
    const results = await Promise.allSettled([
      decideApproval(checker, { requestId: approvalRequestId, approve: true, reason: 'ok' }),
      decideApproval(checker, { requestId: approvalRequestId, approve: true, reason: 'ok again' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await physical(f.skuId)).toBe(13);
    expect(await db.stockAdjustment.count({ where: { approvalRequestId } })).toBe(1);
  });
});
