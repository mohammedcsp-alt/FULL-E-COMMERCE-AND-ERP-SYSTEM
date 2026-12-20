import 'server-only';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { parseIqdAmount } from '@/lib/money';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { createApprovalRequestInTx } from './approvals';

/**
 * Customer payments (V3.4, SAL-09, D-SAL-07). Records cash received at the office or a bank transfer with its reference.
 * Each payment can be allocated to ISSUED invoices of one order; an allocation may not exceed the invoice's open balance.
 * An unallocated remainder is kept as customer credit on the order. Courier COD collections are NOT recorded here; they
 * come from courier reports in accounting. Operators must not record the same money in both places.
 *
 * Open balance of an invoice = grand total − POSTED credit notes on it − allocations from RECORDED or REVERSAL_PENDING
 * payments. Reversal is a maker–checker request (approval kind PAYMENT_REVERSAL); until approved the money still counts.
 */

export type AllocationInput = { invoiceId: string; amount: string };

/** Payment statuses that still count against the customer's balance (REVERSED does not). */
export const ACTIVE_PAYMENT_STATUSES = ['RECORDED', 'REVERSAL_PENDING'] as const;

/**
 * Balance of the order's current ISSUED invoice. Credit notes (POSTED), allocations and courier COD collections are counted
 * for the WHOLE order, not only the current revision: a note, allocation or collection made against an earlier revision
 * still settles money the customer paid, and a later goods revision does not cancel it.
 *
 * open       = current grand total − POSTED credit notes − allocations of active payments − COD collected by the courier
 * unapplied  = active payment amounts not allocated to any invoice (customer credit on this order)
 * balance    = open − unapplied (what the customer still owes on this order; negative = credit owed to the customer)
 */
export async function openBalancesOfOrder(tx: Tx | typeof db, orderId: string) {
  const invoices = await tx.salesInvoice.findMany({ where: { orderId, status: 'ISSUED' }, orderBy: { revision: 'desc' }, take: 1 });
  const inv = invoices[0];
  if (!inv) return null;
  const credits = await tx.creditNote.aggregate({ where: { orderId, status: 'POSTED' }, _sum: { amount: true } });
  const allocs = await tx.paymentAllocation.aggregate({
    where: { payment: { orderId, status: { in: [...ACTIVE_PAYMENT_STATUSES] } } },
    _sum: { amount: true },
  });
  const received = await tx.customerPayment.aggregate({ where: { orderId, status: { in: [...ACTIVE_PAYMENT_STATUSES] } }, _sum: { amount: true } });
  const shipment = await tx.courierShipment.findUnique({ where: { orderId }, select: { codCollected: true } });
  const credited = credits._sum.amount ?? new Prisma.Decimal(0);
  const paid = allocs._sum.amount ?? new Prisma.Decimal(0);
  const receivedTotal = received._sum.amount ?? new Prisma.Decimal(0);
  const codCollected = shipment?.codCollected ?? new Prisma.Decimal(0);
  const unapplied = receivedTotal.sub(paid);
  const open = inv.grandTotal.sub(credited).sub(paid).sub(codCollected);
  return { invoice: inv, credited, paid, codCollected, unapplied, open, balance: open.sub(unapplied) };
}

async function nextPaymentNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('customer_payment_seq') AS n`;
  return `PAY-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

export async function recordPayment(
  actor: CurrentUser,
  input: { orderId: string; method: 'CASH' | 'BANK_TRANSFER'; amount: string; bankReference?: string; note?: string; allocations: AllocationInput[] },
) {
  if (!actor.permissions.has(PERMISSIONS.PAYMENT_RECORD)) throw errors.forbidden();
  const amount = parseIqdAmount(input.amount);
  if (!amount || amount.lte(0)) throw errors.validation('Amount must be a positive whole IQD value');
  const reference = input.bankReference?.trim() || null;
  if (input.method === 'BANK_TRANSFER' && (!reference || reference.length < 3)) throw errors.validation('A bank transfer needs its bank reference (at least 3 characters)');
  const note = input.note?.trim() || null;

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${input.orderId}::uuid FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, customerId: true, status: true } });
    if (!order) throw errors.notFound('Order not found');
    if (order.status === 'CANCELLED') throw errors.conflict('A cancelled order takes no payments');
    // The courier has already collected this order's money as COD. A customer payment on the same order would count it twice.
    const shipment = await tx.courierShipment.findUnique({ where: { orderId: order.id }, select: { codCollected: true } });
    if (shipment && shipment.codCollected !== null) {
      throw errors.conflict('The courier has already collected COD on this order. Recording a customer payment as well would count the same money twice.');
    }

    let allocated = new Prisma.Decimal(0);
    const seen = new Set<string>();
    const rows: Array<{ invoiceId: string; amount: Prisma.Decimal }> = [];
    for (const a of input.allocations) {
      if (seen.has(a.invoiceId)) throw errors.validation('Each invoice can be allocated once per payment');
      seen.add(a.invoiceId);
      const value = parseIqdAmount(a.amount);
      if (!value || value.lte(0)) throw errors.validation('Allocation amounts must be positive whole IQD values');
      await tx.$queryRaw`SELECT "id" FROM "sales_invoices" WHERE "id" = ${a.invoiceId}::uuid FOR UPDATE`;
      const inv = await tx.salesInvoice.findUnique({ where: { id: a.invoiceId } });
      if (!inv || inv.orderId !== order.id) throw errors.validation('Invoice does not belong to this order');
      if (inv.status !== 'ISSUED') throw errors.validation('Payments can be allocated only to the current invoice revision');
      const bal = await openBalancesOfOrder(tx, order.id);
      const open = bal && bal.invoice.id === inv.id ? bal.open : new Prisma.Decimal(0);
      if (value.gt(open)) throw errors.validation(`Allocation exceeds the open balance of ${open.toFixed(0)} IQD on ${inv.invoiceNumber}`);
      allocated = allocated.add(value);
      rows.push({ invoiceId: inv.id, amount: value });
    }
    if (allocated.gt(amount)) throw errors.validation('Allocations exceed the amount received');

    const payment = await tx.customerPayment.create({
      data: {
        paymentNumber: await nextPaymentNumber(tx),
        orderId: order.id,
        customerId: order.customerId,
        method: input.method,
        amount,
        bankReference: reference,
        note,
        receivedAt: new Date(),
        recordedById: actor.id,
        allocations: { create: rows.map((r) => ({ invoiceId: r.invoiceId, amount: r.amount })) },
      },
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'customer_payment.recorded',
      entityType: 'customer_payment',
      entityId: payment.id,
      after: { amount: amount.toFixed(0), method: input.method, allocated: allocated.toFixed(0), unallocated: amount.sub(allocated).toFixed(0) },
    });
    return payment;
  });
}

/** Opens a maker–checker request to reverse a payment. The payment still counts until a second person approves. */
export async function requestPaymentReversal(actor: CurrentUser, paymentId: string, reason: string) {
  if (!actor.permissions.has(PERMISSIONS.PAYMENT_RECORD)) throw errors.forbidden();
  const why = reason.trim();
  if (why.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "customer_payments" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;
    const p = await tx.customerPayment.findUnique({ where: { id: paymentId } });
    if (!p) throw errors.notFound('Payment not found');
    if (p.status !== 'RECORDED') throw errors.conflict('Only a recorded payment can be reversed');
    const req = await createApprovalRequestInTx(tx, {
      kind: 'PAYMENT_REVERSAL',
      subjectType: 'customer_payment',
      subjectId: p.id,
      payload: { amount: p.amount.toFixed(0) },
      reason: why,
      makerId: actor.id,
      idempotencyKey: `payment-reversal:${p.id}`,
    });
    return tx.customerPayment.update({ where: { id: p.id }, data: { status: 'REVERSAL_PENDING', reversalRequestId: req.id } });
  });
}

/** Called by the approval service inside the checker's transaction. */
export async function reversePaymentInTx(tx: Tx, paymentId: string, actorId: string): Promise<string> {
  const p = await tx.customerPayment.findUnique({ where: { id: paymentId } });
  if (!p) throw errors.notFound('Payment not found');
  if (p.status !== 'REVERSAL_PENDING') throw errors.conflict('Payment is not awaiting reversal');
  await tx.customerPayment.update({ where: { id: p.id }, data: { status: 'REVERSED', reversedAt: new Date() } });
  await writeAudit(tx, { actorId, action: 'customer_payment.reversed', entityType: 'customer_payment', entityId: p.id, after: { amount: p.amount.toFixed(0) } });
  return p.id;
}

export async function rejectPaymentReversalInTx(tx: Tx, paymentId: string): Promise<void> {
  await tx.customerPayment.update({ where: { id: paymentId }, data: { status: 'RECORDED', reversalRequestId: null } });
}

export async function listPayments(input: { q: string; status: '' | 'RECORDED' | 'REVERSAL_PENDING' | 'REVERSED'; page: number; pageSize: number }) {
  const where: Prisma.CustomerPaymentWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { OR: [{ paymentNumber: { contains: input.q, mode: 'insensitive' } }, { order: { orderNumber: { contains: input.q, mode: 'insensitive' } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.customerPayment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (input.page - 1) * input.pageSize, take: input.pageSize, include: { order: { select: { orderNumber: true } } } }),
    db.customerPayment.count({ where }),
  ]);
  return {
    total,
    items: rows.map((p) => ({ id: p.id, paymentNumber: p.paymentNumber, orderNumber: p.order.orderNumber, method: p.method, status: p.status, amount: p.amount.toFixed(0), receivedAt: p.receivedAt })),
  };
}

export async function getPayment(id: string) {
  const p = await db.customerPayment.findUnique({
    where: { id },
    include: { order: { select: { id: true, orderNumber: true } }, allocations: { include: { invoice: { select: { invoiceNumber: true } } } } },
  });
  if (!p) throw errors.notFound('Payment not found');
  return {
    id: p.id,
    paymentNumber: p.paymentNumber,
    status: p.status,
    method: p.method,
    amount: p.amount.toFixed(0),
    bankReference: p.bankReference,
    note: p.note,
    receivedAt: p.receivedAt,
    reversedAt: p.reversedAt,
    recordedById: p.recordedById,
    reversalRequestId: p.reversalRequestId,
    order: p.order,
    allocations: p.allocations.map((a) => ({ invoiceNumber: a.invoice.invoiceNumber, amount: a.amount.toFixed(0) })),
  };
}

/** Balance view for an order: its current invoice, what was credited and paid, and what remains open. */
export async function orderBalance(orderId: string) {
  const b = await openBalancesOfOrder(db, orderId);
  if (!b) return null;
  const payments = await db.customerPayment.findMany({ where: { orderId }, orderBy: { createdAt: 'desc' }, select: { id: true, paymentNumber: true, method: true, status: true, amount: true, receivedAt: true } });
  return {
    invoice: { id: b.invoice.id, invoiceNumber: b.invoice.invoiceNumber, grandTotal: b.invoice.grandTotal.toFixed(0) },
    credited: b.credited.toFixed(0),
    paid: b.paid.toFixed(0),
    codCollected: b.codCollected.toFixed(0),
    unapplied: b.unapplied.toFixed(0),
    open: b.open.toFixed(0),
    balance: b.balance.toFixed(0),
    payments: payments.map((p) => ({ id: p.id, paymentNumber: p.paymentNumber, method: p.method, status: p.status, amount: p.amount.toFixed(0), receivedAt: p.receivedAt })),
  };
}
