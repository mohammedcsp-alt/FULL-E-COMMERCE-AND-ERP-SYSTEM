import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

/**
 * Shared fixture for the V3.4 financial-control tests (not a test file: no .test suffix, so vitest does not collect it).
 * One courier with a NET_DEDUCTION agreement (fee 3000), one handed-over order with an ISSUED invoice of `qty` units.
 */
const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);
export const NET_FEE = 3000;

export async function handedOverOrder(qty = 2) {
  const manager = await actorFor(STAFF.manager);
  const accountant = await actorFor(STAFF.accountant);
  const courier = await createCourier(manager, { name: uniq('FIN COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: String(NET_FEE), reason: 'financial controls fixture' });
  const item = await makeSku({ nameEn: uniq('FIN ITEM '), physical: 100 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty }]);
  await db.$transaction((tx) =>
    createShipmentForHandover(tx, {
      order: { id: order.id, shippingFee: order.shippingFee, governorateId: order.governorateId, orderNumber: order.orderNumber },
      acceptedLines: order.items.map((i) => ({ skuId: i.skuId, sku: i.skuSnapshot, title: i.titleSnapshot, unitPrice: i.unitPrice, qty: i.qty })),
      courierId: courier.id,
      trackingNote: null,
      actorId: manager.id,
    }),
  );
  const invoice = await db.salesInvoice.findFirstOrThrow({ where: { orderId: order.id, status: 'ISSUED' } });
  const shipment = await db.courierShipment.findUniqueOrThrow({ where: { orderId: order.id } });
  const line = (invoice.lines as unknown as Array<{ sku: string; unitPrice: string; qty: number; lineTotal: string }>)[0];
  return {
    manager,
    accountant,
    courierId: courier.id,
    customerId: order.customerId,
    orderId: order.id,
    orderNumber: order.orderNumber,
    invoice,
    shipment,
    sku: line.sku,
    unitPrice: line.unitPrice,
    total: invoice.grandTotal.toFixed(0),
  };
}
