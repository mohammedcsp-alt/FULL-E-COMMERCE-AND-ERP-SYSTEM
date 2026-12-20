import 'server-only';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';

/**
 * Delivery outcome from the courier's report (audit F3, SAL-10). Written once, from HANDED_OVER only. Records what the
 * courier reported; it moves no stock and no money. Goods that come back are handled by a Sales Return (inspection and
 * restock happen there). A rejected or returned parcel cannot have COD collected.
 */
export const DELIVERY_OUTCOMES = ['DELIVERED_REPORTED', 'PARTIALLY_REJECTED', 'REJECTED', 'RETURNED'] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

export async function recordDeliveryOutcome(actor: CurrentUser, shipmentId: string, outcome: DeliveryOutcome, reason: string) {
  if (!actor.permissions.has(PERMISSIONS.FULFILLMENT_HANDOVER)) throw errors.forbidden();
  if (!(DELIVERY_OUTCOMES as readonly string[]).includes(outcome)) throw errors.validation('Unknown delivery outcome');
  const why = reason.trim();
  if (why.length < 3) throw errors.validation('Give a reason or courier reference (at least 3 characters)');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "courier_shipments" WHERE "id" = ${shipmentId}::uuid FOR UPDATE`;
    const s = await tx.courierShipment.findUnique({ where: { id: shipmentId }, select: { id: true, deliveryStatus: true } });
    if (!s) throw errors.notFound('Shipment not found');
    if (s.deliveryStatus !== 'HANDED_OVER') throw errors.conflict(`Outcome already recorded (${s.deliveryStatus})`);
    const updated = await tx.courierShipment.update({ where: { id: s.id }, data: { deliveryStatus: outcome } });
    await writeAudit(tx, { actorId: actor.id, action: 'shipment.delivery_outcome', entityType: 'courier_shipment', entityId: s.id, after: { deliveryStatus: outcome }, reason: why });
    return updated;
  });
}
