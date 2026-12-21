import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { assignJob, startPicking, submitPick, startChecking, submitCheck, startPacking, addPackage, scanParcel } from '@/modules/fulfillment/service';
import { actorFor, createActiveCustomer, createSkuFixture, placeTestOrder, STAFF } from '../helpers/fixtures';

/** Parcel barcodes: unique per package, scannable, never reused. Synthetic order, customer and SKU. */
async function jobInPacking() {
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
  return { job, packer, manager };
}

describe('parcel barcodes and scan lookup', () => {
  it('gives every package its own PKG- code and the scan returns the same package', async () => {
    const { job, packer } = await jobInPacking();
    const p1 = await addPackage(packer, job.id, { weightGrams: 800 });
    const p2 = await addPackage(packer, job.id, { weightGrams: 900 });
    expect(p1.parcelBarcode).toMatch(/^PKG-[0-9A-F]{10}$/);
    expect(p2.parcelBarcode).not.toBe(p1.parcelBarcode);

    const scanned = await scanParcel(packer, p1.parcelBarcode!.toLowerCase());
    expect(scanned.packageNo).toBe(1);
    expect(scanned.job.id).toBe(job.id);
    expect(scanned.job.prepDocumentNo).toBe(job.prepDocumentNo);
    expect(scanned.weightGrams).toBe(800);
  });

  it('refuses malformed codes and reports unknown codes as not found', async () => {
    const { packer } = await jobInPacking();
    await expect(scanParcel(packer, 'not-a-code')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(scanParcel(packer, 'PKG-0000000000')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a user without fulfillment access cannot scan', async () => {
    const { packer } = await jobInPacking();
    const accountant = await actorFor(STAFF.accountant);
    await expect(scanParcel(accountant, 'PKG-0000000000')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(packer).toBeTruthy();
  });
});
