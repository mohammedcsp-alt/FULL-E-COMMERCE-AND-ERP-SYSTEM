import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createAgreement, createCourier } from '@/modules/accounting/service';
import { createShipmentForHandover } from '@/modules/accounting/shipments';
import {
  cancelDeliveryNote,
  getDeliveryContext,
  getDeliveryNote,
  issueDeliveryNote,
  listDeliveryNotes,
  recordDeliveryNotePrint,
} from '@/modules/sales/delivery-notes';
import { actorFor, createActiveCustomer, placeTestOrder, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';

const YESTERDAY = () => new Date(Date.now() - 24 * 3600 * 1000);

/** A handed-over order with an ISSUED invoice of 3 units of one SKU. */
async function handedOverOrder() {
  const manager = await actorFor(STAFF.manager);
  const courier = await createCourier(manager, { name: uniq('DN COURIER ') });
  await createAgreement(manager, { courierId: courier.id, settlementMode: 'NET_DEDUCTION', effectiveFrom: YESTERDAY(), serviceFee: '3000', reason: 'dn fixture' });
  const item = await makeSku({ nameEn: uniq('DN ITEM '), physical: 50 });
  const customer = await createActiveCustomer('LEVEL_A');
  const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 3 }]);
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
  const line = (invoice.lines as unknown as Array<{ sku: string }>)[0];
  return { orderId: order.id, sku: line.sku, manager };
}

describe('V3.4 delivery notes (dispatch documents)', () => {
  it('issues a numbered note with quantities and recipient but no prices', async () => {
    const { orderId, sku, manager } = await handedOverOrder();
    const dn = await issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 1 }], courierName: 'Test courier' });
    expect(dn.deliveryNoteNumber).toMatch(/^DN-\d{4}-\d{6}$/);
    expect(dn.status).toBe('ISSUED');
    const detail = await getDeliveryNote(dn.id);
    expect(detail.lines).toHaveLength(1);
    expect(Object.keys(detail.lines[0]).sort()).toEqual(['qty', 'sku', 'title']);
    expect(JSON.stringify(detail)).not.toMatch(/unitPrice|lineTotal|grandTotal/);
    expect(detail.recipient).not.toBeNull();
  });

  it('cannot ship more than invoiced in total across notes, and rejects unknown SKUs and duplicate lines', async () => {
    const { orderId, sku, manager } = await handedOverOrder();
    await issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 2 }] });
    await expect(issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 2 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(issueDeliveryNote(manager, { orderId, lines: [{ sku: 'NOT-ON-INVOICE', qty: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 1 }, { sku, qty: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 0 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    // the remaining single unit still ships
    const last = await issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 1 }] });
    expect(last.status).toBe('ISSUED');
    const ctx = await getDeliveryContext(orderId);
    expect(ctx.lines[0].remainingQty).toBe(0);
  });

  it('refuses a note for an order with no issued invoice', async () => {
    const manager = await actorFor(STAFF.manager);
    const item = await makeSku({ nameEn: uniq('DN NOINV '), physical: 20 });
    const customer = await createActiveCustomer('LEVEL_A');
    const { order } = await placeTestOrder(customer, [{ sku: item.sku, qty: 1 }]);
    await expect(issueDeliveryNote(manager, { orderId: order.id, lines: [{ sku: item.sku, qty: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('cancelling a note releases its quantity; only issued notes can be cancelled and a reason is required', async () => {
    const { orderId, sku, manager } = await handedOverOrder();
    const dn = await issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 3 }] });
    await expect(cancelDeliveryNote(manager, dn.id, 'x')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const cancelled = await cancelDeliveryNote(manager, dn.id, 'wrong quantity keyed');
    expect(cancelled.status).toBe('CANCELLED');
    await expect(cancelDeliveryNote(manager, dn.id, 'again please')).rejects.toMatchObject({ code: 'CONFLICT' });
    const ctx = await getDeliveryContext(orderId);
    expect(ctx.lines[0].remainingQty).toBe(3);
    const replacement = await issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 3 }] });
    expect(replacement.deliveryNoteNumber).not.toBe(dn.deliveryNoteNumber);
  });

  it('an accountant without delivery permissions is refused', async () => {
    const { orderId, sku } = await handedOverOrder();
    const accountant = await actorFor(STAFF.accountant);
    await expect(issueDeliveryNote(accountant, { orderId, lines: [{ sku, qty: 1 }] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('printing counts copies and writes an audit entry; listing finds the note by number', async () => {
    const { orderId, sku, manager } = await handedOverOrder();
    const dn = await issueDeliveryNote(manager, { orderId, lines: [{ sku, qty: 1 }] });
    expect(await recordDeliveryNotePrint(manager, dn.id)).toBe(1);
    expect(await recordDeliveryNotePrint(manager, dn.id)).toBe(2);
    const audits = await db.auditLog.count({ where: { action: 'delivery_note.print', entityId: dn.id } });
    expect(audits).toBe(2);
    const list = await listDeliveryNotes({ q: dn.deliveryNoteNumber, status: '', page: 1, pageSize: 10 });
    expect(list.items.map((i) => i.id)).toContain(dn.id);
  });
});
