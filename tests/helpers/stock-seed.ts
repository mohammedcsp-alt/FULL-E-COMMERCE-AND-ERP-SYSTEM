import { db } from '@/lib/db';
import { lockBalances, syncAlerts } from '@/modules/inventory/inventory';

/**
 * TEST FIXTURE ONLY. Sets physical stock without an approval so tests can arrange starting quantities.
 * Application code must never import this file: every production stock change goes through an approved request.
 */
export async function seedPhysicalForTests(skuId: string, mode: 'SET' | 'DELTA', value: number) {
  return db.$transaction(async (tx) => {
    const b = (await lockBalances(tx, [skuId])).get(skuId)!;
    const after = mode === 'SET' ? value : b.physicalOnHand + value;
    if (after < 0 || after < b.reservedQty) throw new Error(`test fixture would break stock rules: ${after}`);
    await tx.inventoryBalance.update({ where: { skuId }, data: { physicalOnHand: after, version: { increment: 1 } } });
    await syncAlerts(tx, [skuId]);
    return after;
  });
}
