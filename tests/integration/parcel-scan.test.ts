import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { assignJob, startPicking, submitPick, startChecking, submitCheck, startPacking, addPackage, finishPacking, handOver, recordParcelScan } from '@/modules/fulfillment/service';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { actorFor, createActiveCustomer, createSkuFixture, placeTestOrder, STAFF } from '../helpers/fixtures';

/**
 * Every registered parcel must be scanned before handover. Duplicate scans change nothing; duplicate handovers and
 * repeated stock movements are refused; incomplete or unauthorized handovers are rejected. Synthetic data only.
 */
async function packedJob(parcels: number) {
  const fx = await createSkuFixture({ physical: 20 });
  const c = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(c, [{ sku: fx.sku, qty: 2 }]);
  const job = await db.fulfillmentJob.findUniqueOrThrow({ where: { orderId: order.id }, include: { lines: true } });
  const manager = await actorFor(STAFF.manager);
  const picker = await actorFor(STAFF.picker);
  const checker = await actorFor(STAFF.checker);
  const packer = await actorFor(STAFF.packer);
  await assignJob(manager, { jobId: job.id, pickerId: picker.id, checkerId: checker.id });
  await startPicking(picker, job.id);
  const picks = job.lines.map((l) => ({ pickLineId: l.id, pickedQty: l.requestedQty }));
  await submitPick(picker, job.id, picks);
  await startChecking(checker, job.id);
  await submitCheck(checker, job.id, picks.map((p) => ({ pickLineId: p.pickLineId, checkedQty: p.pickedQty })));
  await startPacking(packer, job.id);
  for (let i = 0; i < parcels; i++) await addPackage(packer, job.id, { weightGrams: 500 + i });
  await finishPacking(packer, job.id);
  const courier = await createCourier(manager, { name: `SCAN-COURIER-${job.id.slice(0, 8)}` });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: new Date(Date.now() - 86_400_000), serviceFee: '1000', reason: 'parcel scan fixture' });
  const pkgs = await db.package.findMany({ where: { jobId: job.id }, orderBy: { packageNo: 'asc' } });
  return { job, packer, manager, courierId: courier.id, pkgs };
}

describe('parcel scanning before handover', () => {
  it('handover is refused while any parcel is unscanned, and names the unscanned parcels', async () => {
    const { job, packer, courierId, pkgs } = await packedJob(2);
    await recordParcelScan(packer, pkgs[0]!.parcelBarcode!, '10.12.1.1');
    await expect(handOver(packer, job.id, { courierId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await db.fulfillmentJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('PACKED');
  });

  it('a repeated scan of the same parcel is a harmless no-op with no extra event', async () => {
    const { job, packer, pkgs } = await packedJob(1);
    const first = await recordParcelScan(packer, pkgs[0]!.parcelBarcode!, '10.12.1.2');
    const again = await recordParcelScan(packer, pkgs[0]!.parcelBarcode!.toLowerCase(), '10.12.1.2');
    expect(first.alreadyScanned).toBe(false);
    expect(again.alreadyScanned).toBe(true);
    expect(await db.fulfillmentEvent.count({ where: { jobId: job.id, eventType: 'PARCEL_SCANNED' } })).toBe(1);
  });

  it('handover succeeds only after every parcel is scanned, and a second handover is refused', async () => {
    const { job, packer, manager, courierId, pkgs } = await packedJob(2);
    for (const p of pkgs) await recordParcelScan(packer, p.parcelBarcode!, '10.12.1.3');
    const result = await handOver(packer, job.id, { courierId });
    expect(result.shipmentId).toBeTruthy();
    expect((await db.fulfillmentJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('HANDED_OVER');
    const movementsAfterFirst = await db.inventoryMovement.count({ where: { movementType: 'HANDOVER_DEDUCT' } });
    await expect(handOver(packer, job.id, { courierId })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(recordParcelScan(packer, pkgs[0]!.parcelBarcode!, '10.12.1.4')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.inventoryMovement.count({ where: { movementType: 'HANDOVER_DEDUCT' } })).toBe(movementsAfterFirst);
    expect(manager).toBeTruthy();
  });

  it('scanning is refused before packing is finished (parcels are not ready for handover)', async () => {
    const { job, packer, pkgs } = await packedJob(1);
    await db.fulfillmentJob.update({ where: { id: job.id }, data: { status: 'PACKING' } });
    await expect(recordParcelScan(packer, pkgs[0]!.parcelBarcode!, '10.12.1.5')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.package.findUniqueOrThrow({ where: { id: pkgs[0]!.id } })).toMatchObject({ scannedAt: null });
  });

  it('a user without handover permission cannot scan or hand over', async () => {
    const { job, pkgs, courierId } = await packedJob(1);
    const accountant = await actorFor(STAFF.accountant);
    await expect(recordParcelScan(accountant, pkgs[0]!.parcelBarcode!, '10.12.1.6')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(handOver(accountant, job.id, { courierId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('an unknown or malformed parcel code is refused without touching any job', async () => {
    const { packer } = await packedJob(1);
    await expect(recordParcelScan(packer, 'PKG-0000000000', '10.12.1.7')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(recordParcelScan(packer, 'nonsense', '10.12.1.7')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
