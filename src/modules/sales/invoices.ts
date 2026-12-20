import 'server-only';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';

/**
 * Sales Invoices (SAL-06). Read and print services over the authoritative `SalesInvoice` table, which is written only by
 * the accounting/fulfillment services (issued at handover, revised on goods adjustments). Nothing here edits an invoice.
 */

export type InvoiceLine = { sku: string; title: string; unitPrice: string; qty: number; lineTotal: string };

export async function listSalesInvoices(input: { q: string; status: '' | 'ISSUED' | 'SUPERSEDED'; page: number; pageSize: number }) {
  const where = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { OR: [{ invoiceNumber: { contains: input.q, mode: 'insensitive' as const } }, { order: { orderNumber: { contains: input.q, mode: 'insensitive' as const } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.salesInvoice.findMany({
      where,
      orderBy: [{ issuedAt: 'desc' }, { revision: 'desc' }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { order: { select: { orderNumber: true, customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } } } } },
    }),
    db.salesInvoice.count({ where }),
  ]);
  return {
    total,
    items: rows.map((i) => ({
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      revision: i.revision,
      status: i.status,
      orderNumber: i.order.orderNumber,
      customerPhone: i.order.customer.phone,
      grandTotal: i.grandTotal.toFixed(0),
      issuedAt: i.issuedAt,
    })),
  };
}

export async function getSalesInvoice(id: string) {
  const inv = await db.salesInvoice.findUnique({
    where: { id },
    include: { order: { select: { id: true, orderNumber: true, status: true, customer: { select: { phone: true, customerProfile: { select: { displayName: true, legalName: true } } } } } } },
  });
  if (!inv) throw errors.notFound('Invoice not found');
  const siblings = await db.salesInvoice.findMany({
    where: { orderId: inv.orderId },
    orderBy: { revision: 'asc' },
    select: { id: true, invoiceNumber: true, revision: true, status: true, grandTotal: true, issuedAt: true, reason: true },
  });
  return {
    id: inv.id,
    invoiceNumber: inv.invoiceNumber,
    revision: inv.revision,
    status: inv.status,
    currency: inv.currency,
    goodsTotal: inv.goodsTotal.toFixed(0),
    customerDeliveryFee: inv.customerDeliveryFee.toFixed(0),
    grandTotal: inv.grandTotal.toFixed(0),
    lines: (inv.lines as unknown as InvoiceLine[]) ?? [],
    reason: inv.reason,
    issuedAt: inv.issuedAt,
    printCount: inv.printCount,
    order: { id: inv.order.id, orderNumber: inv.order.orderNumber, status: inv.order.status },
    customer: { phone: inv.order.customer.phone, displayName: inv.order.customer.customerProfile?.displayName ?? null, legalName: inv.order.customer.customerProfile?.legalName ?? null },
    revisions: siblings.map((s) => ({ ...s, grandTotal: s.grandTotal.toFixed(0) })),
  };
}

/**
 * Counts one printed copy and writes an audit entry in the same transaction. Each render of the print view is one print.
 * The printed document is not an edit: the invoice row is not changed except for `printCount`.
 */
export async function recordInvoicePrint(id: string, actorId: string): Promise<number> {
  return db.$transaction(async (tx) => {
    const inv = await tx.salesInvoice.findUnique({ where: { id }, select: { id: true, invoiceNumber: true } });
    if (!inv) throw errors.notFound('Invoice not found');
    const updated = await tx.salesInvoice.update({ where: { id }, data: { printCount: { increment: 1 } }, select: { printCount: true } });
    await writeAudit(tx, { actorId, action: 'sales.invoice.print', entityType: 'sales_invoice', entityId: id, after: { printCount: updated.printCount, invoiceNumber: inv.invoiceNumber } });
    return updated.printCount;
  });
}
