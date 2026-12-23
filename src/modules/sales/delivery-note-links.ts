import 'server-only';
import { db } from '@/lib/db';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { parseDeliveryLines } from './delivery-notes';

/**
 * Read-only operational context for a delivery notification (04-Delivery-Notifications integrations).
 *
 * Every figure comes from the authoritative record that owns it: the fulfilment job (picking, checking, packing,
 * parcels and barcodes), the courier shipment (handover, courier, tracking note), sales returns and invoices. A
 * delivery note never writes to these records, never creates a second workflow and never posts money. Each section is
 * returned only when the actor holds the permission that owns the data.
 */

export type RelatedVisibility = { fulfillment: boolean; shipment: boolean; returns: boolean; invoices: boolean };

export function relatedVisibility(actor: CurrentUser): RelatedVisibility {
  const p = actor.permissions;
  return {
    fulfillment: p.has(PERMISSIONS.FULFILLMENT_VIEW),
    shipment: p.has(PERMISSIONS.FULFILLMENT_VIEW) || p.has(PERMISSIONS.FINANCE_VIEW),
    returns: p.has(PERMISSIONS.RETURN_VIEW),
    invoices: p.has(PERMISSIONS.FINANCE_VIEW),
  };
}

export type CoverageState = 'NONE' | 'PARTIAL' | 'FULL';

export async function orderCoverage(orderId: string) {
  const items = await db.orderItem.findMany({
    where: { orderId },
    select: { id: true, skuSnapshot: true, qty: true, titleSnapshot: true },
  });
  const notes = await db.deliveryNote.findMany({
    where: { orderId, status: 'ISSUED' },
    select: { lines: true, rows: { select: { orderItemId: true, sku: true, countedQty: true, requestedQty: true } } },
  });
  const delivered = new Map<string, number>();
  for (const n of notes) {
    if (n.rows.length > 0) {
      for (const r of n.rows) {
        const qty = r.countedQty ?? r.requestedQty;
        delivered.set(r.orderItemId, (delivered.get(r.orderItemId) ?? 0) + qty);
      }
    } else {
      // Legacy notes keep only the JSON snapshot; map by SKU snapshot.
      for (const l of parseDeliveryLines(n.lines)) {
        const item = items.find((i) => i.skuSnapshot === l.sku);
        if (item) delivered.set(item.id, (delivered.get(item.id) ?? 0) + l.qty);
      }
    }
  }
  const lines = items.map((i) => {
    const deliveredQty = Math.min(i.qty, delivered.get(i.id) ?? 0);
    return {
      orderItemId: i.id,
      sku: i.skuSnapshot,
      title: i.titleSnapshot,
      orderedQty: i.qty,
      deliveredQty,
      outstandingQty: i.qty - deliveredQty,
    };
  });
  const orderedQty = lines.reduce((s, l) => s + l.orderedQty, 0);
  const deliveredQty = lines.reduce((s, l) => s + l.deliveredQty, 0);
  const state: CoverageState = deliveredQty === 0 ? 'NONE' : deliveredQty >= orderedQty ? 'FULL' : 'PARTIAL';
  return { state, orderedQty, deliveredQty, outstandingQty: orderedQty - deliveredQty, lines };
}

export async function loadRelatedOperations(actor: CurrentUser, orderId: string) {
  const vis = relatedVisibility(actor);
  const [job, shipment, returns, invoices, coverage] = await Promise.all([
    vis.fulfillment
      ? db.fulfillmentJob.findUnique({
          where: { orderId },
          select: {
            id: true,
            status: true,
            prepDocumentNo: true,
            startedAt: true,
            completedAt: true,
            lines: { select: { orderItemId: true, requestedQty: true, pickedQty: true, checkedQty: true, resolvedQty: true, discrepancyReason: true } },
            packages: {
              orderBy: { packageNo: 'asc' },
              select: { id: true, packageNo: true, label: true, parcelBarcode: true, trackingCode: true, weightGrams: true, scannedAt: true },
            },
          },
        })
      : null,
    vis.shipment
      ? db.courierShipment.findUnique({
          where: { orderId },
          select: {
            id: true,
            deliveryStatus: true,
            handedOverAt: true,
            trackingNote: true,
            codExpectedBase: true,
            codCollected: true,
            courier: { select: { id: true, name: true } },
          },
        })
      : null,
    vis.returns
      ? db.salesReturn.findMany({
          where: { orderId },
          orderBy: { requestedAt: 'desc' },
          select: {
            id: true,
            returnNumber: true,
            status: true,
            lines: { select: { requestedQty: true, receivedQty: true } },
          },
        })
      : [],
    vis.invoices
      ? db.salesInvoice.findMany({
          where: { orderId },
          orderBy: { revision: 'asc' },
          select: { id: true, invoiceNumber: true, status: true, revision: true },
        })
      : [],
    orderCoverage(orderId),
  ]);

  return {
    visibility: vis,
    fulfillment: job
      ? {
          id: job.id,
          status: job.status,
          documentNo: job.prepDocumentNo,
          startedAt: job.startedAt,
          completedAt: job.completedAt,
          pickLines: job.lines,
          parcels: job.packages,
          parcelsScanned: job.packages.filter((p) => p.scannedAt).length,
        }
      : null,
    shipment: shipment
      ? {
          id: shipment.id,
          courierId: shipment.courier.id,
          courierName: shipment.courier.name,
          deliveryStatus: shipment.deliveryStatus,
          handedOverAt: shipment.handedOverAt,
          trackingNote: shipment.trackingNote,
          codExpected: shipment.codExpectedBase,
          codCollected: shipment.codCollected,
        }
      : null,
    returns: returns.map((r) => ({
      id: r.id,
      returnNumber: r.returnNumber,
      status: r.status,
      requestedQty: r.lines.reduce((s, l) => s + l.requestedQty, 0),
      receivedQty: r.lines.reduce((s, l) => s + (l.receivedQty ?? 0), 0),
    })),
    invoices,
    coverage,
  };
}

/** Delivery operations summary for reports: counts by note status and partial versus full fulfilment per order. */
export async function deliveryOperationsSummary(from: Date | null, to: Date | null, customerId?: string) {
  const range = from || to ? { gte: from ?? undefined, lte: to ?? undefined } : undefined;
  const scope = customerId ? { order: { customerId } } : {};
  const byStatus = await db.deliveryNote.groupBy({
    by: ['status'],
    where: { ...scope, ...(range ? { createdAt: range } : {}) },
    _count: { _all: true },
  });
  const issued = await db.deliveryNote.findMany({
    where: { status: 'ISSUED', ...scope, ...(range ? { issuedAt: range } : {}) },
    select: { orderId: true },
  });
  const ordersTouched = [...new Set(issued.map((n) => n.orderId))];
  const partialOrders = ordersTouched.length;
  let partialCount = 0;
  let fullCount = 0;
  for (const orderId of ordersTouched) {
    const c = await orderCoverage(orderId);
    if (c.state === 'FULL') fullCount += 1;
    else if (c.state === 'PARTIAL') partialCount += 1;
  }
  const counts = Object.fromEntries(byStatus.map((s) => [s.status, s._count._all]));
  return {
    notesByStatus: counts,
    issuedNotes: issued.length,
    ordersWithDeliveries: partialOrders,
    ordersFullyDelivered: fullCount,
    ordersPartiallyDelivered: partialCount,
  };
}
