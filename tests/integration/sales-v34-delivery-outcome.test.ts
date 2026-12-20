import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { createAgreement, createCourier, recordCollection } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { recordDeliveryOutcome } from '@/modules/accounting/delivery-outcome';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

async function handedOver() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('OUT COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'outcome fixture' });
  const item = await makeSku({ nameEn: uniq('OUT ITEM '), physical: 20 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 1 }]);
  const shipment = await db.$transaction((tx) =>
    createShipmentForHandover(tx, {
      order: { id: order.id, shippingFee: order.shippingFee, governorateId: order.governorateId, orderNumber: order.orderNumber },
      acceptedLines: order.items.map((i) => ({ skuId: i.skuId, sku: i.skuSnapshot, title: i.titleSnapshot, unitPrice: i.unitPrice, qty: i.qty })),
      courierId: courier.id,
      trackingNote: null,
      actorId: manager.id,
    }),
  );
  return { manager, shipmentId: (shipment as { id: string }).id ?? (await db.courierShipment.findUniqueOrThrow({ where: { orderId: order.id } })).id };
}

describe('V3.4 delivery outcomes (audit F3, SAL-10)', () => {
  it('records the courier outcome once, from HANDED_OVER only', async () => {
    const { manager, shipmentId } = await handedOver();
    const s = await recordDeliveryOutcome(manager, shipmentId, 'DELIVERED_REPORTED', 'courier report 1001');
    expect(s.deliveryStatus).toBe('DELIVERED_REPORTED');
    await expect(recordDeliveryOutcome(manager, shipmentId, 'RETURNED', 'second report')).rejects.toMatchObject({ code: 'CONFLICT' });
    const audits = await db.auditLog.count({ where: { action: 'shipment.delivery_outcome', entityId: shipmentId } });
    expect(audits).toBe(1);
  });

  it('a reason is required and an accountant without fulfillment handover is refused', async () => {
    const { manager, shipmentId } = await handedOver();
    const accountant = await actorFor(STAFF.accountant);
    await expect(recordDeliveryOutcome(accountant, shipmentId, 'RETURNED', 'no permission')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(recordDeliveryOutcome(manager, shipmentId, 'REJECTED', 'x')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const s = await db.courierShipment.findUniqueOrThrow({ where: { id: shipmentId } });
    expect(s.deliveryStatus).toBe('HANDED_OVER');
  });

  it('a rejected shipment cannot have COD collected', async () => {
    const { manager, shipmentId } = await handedOver();
    await recordDeliveryOutcome(manager, shipmentId, 'REJECTED', 'customer refused parcel');
    await expect(
      recordCollection(manager, { shipmentId, collectedAmount: '0', reference: 'ref', idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
