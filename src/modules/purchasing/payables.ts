import 'server-only';
import { z } from 'zod';
import { Prisma, type ApprovalRequest } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { convertToIqd } from './costing';
import { SUPPLIER_CURRENCIES } from './suppliers';

/**
 * Supplier payables (PUR). Bills (SupplierInvoice) are recorded by purchase.manage.
 * Payments are maker-checker: a request (ApprovalRequest kind SUPPLIER_PAYMENT) is decided by a different user with
 * purchase.approve. The approved effect creates the payment and its allocations in one transaction, locking each invoice
 * so an invoice can never be allocated beyond its amount. Supplier balance = bills - allocations. Unallocated payments are advance credit.
 */

const decimalText = (max: number) => z.string().trim().regex(new RegExp(`^\\d+(\\.\\d{1,${max}})?$`), 'Enter a non-negative decimal number');
const positive = (s: string) => Number(s) > 0;

export const invoiceSchema = z.object({
  supplierId: z.string().uuid(),
  purchaseOrderId: z.string().uuid().nullable().optional(),
  supplierInvoiceNo: z.string().trim().min(1).max(80),
  currency: z.enum(SUPPLIER_CURRENCIES),
  rateToIqd: decimalText(6),
  amountForeign: decimalText(4).refine(positive, 'Amount must be greater than zero'),
  issuedOn: z.coerce.date(),
  dueOn: z.coerce.date().nullable().optional(),
});

export const paymentRequestSchema = z.object({
  supplierId: z.string().uuid(),
  currency: z.enum(SUPPLIER_CURRENCIES),
  rateToIqd: decimalText(6),
  amountForeign: decimalText(4).refine(positive, 'Amount must be greater than zero'),
  paidOn: z.coerce.date(),
  reference: z.string().trim().max(120).nullable().optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  reason: z.string().trim().min(3).max(500),
  allocations: z
    .array(z.object({ invoiceId: z.string().uuid(), amountIqd: decimalText(4).refine(positive, 'Allocation must be greater than zero') }))
    .max(100)
    .default([]),
});

function requirePerm(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

const rateFor = (currency: string, rate: string) => (currency === 'IQD' ? '1' : rate);

export async function recordSupplierInvoice(actor: CurrentUser, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = invoiceSchema.parse(raw);
  if (input.currency === 'IQD' && Number(input.rateToIqd) !== 1) throw errors.validation('IQD bills use a rate of 1');
  const rate = rateFor(input.currency, input.rateToIqd);
  if (Number(rate) <= 0) throw errors.validation('Exchange rate must be greater than zero');
  const amountIqd = convertToIqd(input.amountForeign, rate).toFixed(4);
  return db.$transaction(async (tx) => {
    const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) throw errors.notFound('Supplier not found');
    if (input.purchaseOrderId) {
      const po = await tx.purchaseOrder.findUnique({ where: { id: input.purchaseOrderId } });
      if (!po || po.supplierId !== input.supplierId) throw errors.validation('The purchase order does not belong to this supplier');
    }
    let invoice;
    try {
      invoice = await tx.supplierInvoice.create({
        data: {
          supplierId: input.supplierId,
          purchaseOrderId: input.purchaseOrderId ?? null,
          supplierInvoiceNo: input.supplierInvoiceNo,
          currency: input.currency,
          rateToIqd: rate,
          amountForeign: input.amountForeign,
          amountIqd,
          issuedOn: input.issuedOn,
          dueOn: input.dueOn ?? null,
          createdById: actor.id,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw errors.conflict('This supplier already has a bill with this number');
      throw err;
    }
    await writeAudit(tx, { actorId: actor.id, action: 'supplier_invoice.record', entityType: 'supplier_invoice', entityId: invoice.id, after: { supplierId: input.supplierId, amountIqd }, ip });
    return invoice;
  });
}

/** Outstanding amount of each invoice (IQD): amount minus everything already allocated to it. */
export async function supplierBalance(actor: CurrentUser, supplierId: string) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const [bills, payments, allocations, credits] = await Promise.all([
    db.supplierInvoice.aggregate({ where: { supplierId }, _sum: { amountIqd: true } }),
    db.supplierPayment.aggregate({ where: { supplierId }, _sum: { amountIqd: true } }),
    db.supplierPaymentAllocation.aggregate({ where: { invoice: { supplierId } }, _sum: { amountIqd: true } }),
    db.supplierCreditNote.aggregate({ where: { supplierId }, _sum: { amountIqd: true } }),
  ]);
  const billed = new Prisma.Decimal(bills._sum.amountIqd ?? 0);
  const paid = new Prisma.Decimal(payments._sum.amountIqd ?? 0);
  const allocated = new Prisma.Decimal(allocations._sum.amountIqd ?? 0);
  const credited = new Prisma.Decimal(credits._sum.amountIqd ?? 0);
  return {
    billedIqd: billed.toFixed(4),
    paidIqd: paid.toFixed(4),
    creditNotesIqd: credited.toFixed(4),
    owedIqd: billed.minus(credited).minus(allocated).toFixed(4),
    advanceIqd: paid.minus(allocated).toFixed(4),
  };
}

/** Maker side: creates an approval request. Nothing is paid until a different approver decides it. */
export async function requestSupplierPayment(actor: CurrentUser, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = paymentRequestSchema.parse(raw);
  if (input.currency === 'IQD' && Number(input.rateToIqd) !== 1) throw errors.validation('IQD payments use a rate of 1');
  const rate = rateFor(input.currency, input.rateToIqd);
  if (Number(rate) <= 0) throw errors.validation('Exchange rate must be greater than zero');
  const amountIqd = convertToIqd(input.amountForeign, rate);
  const allocated = input.allocations.reduce((sum, a) => sum.plus(a.amountIqd), new Prisma.Decimal(0));
  if (allocated.greaterThan(amountIqd)) throw errors.validation('Allocations cannot exceed the payment amount');
  const invoiceIds = input.allocations.map((a) => a.invoiceId);
  if (new Set(invoiceIds).size !== invoiceIds.length) throw errors.validation('Each bill can be allocated once per payment');

  return db.$transaction(async (tx) => {
    const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) throw errors.notFound('Supplier not found');
    if (invoiceIds.length) {
      const owned = await tx.supplierInvoice.count({ where: { id: { in: invoiceIds }, supplierId: input.supplierId } });
      if (owned !== invoiceIds.length) throw errors.validation('Every allocated bill must belong to this supplier');
    }
    const request = await tx.approvalRequest.create({
      data: {
        kind: 'SUPPLIER_PAYMENT',
        subjectType: 'supplier',
        subjectId: input.supplierId,
        payload: {
          currency: input.currency,
          rateToIqd: rate,
          amountForeign: input.amountForeign,
          amountIqd: amountIqd.toFixed(4),
          paidOn: input.paidOn.toISOString(),
          reference: input.reference ?? null,
          allocations: input.allocations.map((a) => ({ invoiceId: a.invoiceId, amountIqd: a.amountIqd })),
        } as unknown as Prisma.InputJsonValue,
        reason: input.reason,
        makerId: actor.id,
        idempotencyKey: input.idempotencyKey,
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'approval.requested', entityType: 'approval_request', entityId: request.id, after: { kind: 'SUPPLIER_PAYMENT', subjectId: input.supplierId, amountIqd: amountIqd.toFixed(4) }, ip });
    return request;
  });
}

type PaymentPayload = {
  currency: string;
  rateToIqd: string;
  amountForeign: string;
  amountIqd: string;
  paidOn: string;
  reference: string | null;
  allocations: Array<{ invoiceId: string; amountIqd: string }>;
};

/** Approved effect (called inside the decision transaction). Re-checks outstanding amounts under row locks. */
export async function applySupplierPaymentInTx(tx: Tx, req: ApprovalRequest, actor: CurrentUser): Promise<string> {
  requirePerm(actor, PERMISSIONS.PURCHASE_APPROVE);
  const p = req.payload as unknown as PaymentPayload;
  const payment = await tx.supplierPayment.create({
    data: {
      supplierId: req.subjectId,
      currency: p.currency,
      rateToIqd: p.rateToIqd,
      amountForeign: p.amountForeign,
      amountIqd: p.amountIqd,
      paidOn: new Date(p.paidOn),
      reference: p.reference,
      idempotencyKey: req.idempotencyKey,
      createdById: req.makerId,
    },
  });
  for (const a of p.allocations) {
    await tx.$queryRaw`SELECT "id" FROM "supplier_invoices" WHERE "id" = ${a.invoiceId}::uuid FOR UPDATE`;
    const invoice = await tx.supplierInvoice.findUniqueOrThrow({ where: { id: a.invoiceId } });
    const already = await tx.supplierPaymentAllocation.aggregate({ where: { invoiceId: a.invoiceId }, _sum: { amountIqd: true } });
    const outstanding = new Prisma.Decimal(invoice.amountIqd).minus(already._sum.amountIqd ?? 0);
    if (new Prisma.Decimal(a.amountIqd).greaterThan(outstanding)) {
      throw errors.conflict(`Bill ${invoice.supplierInvoiceNo} has only ${outstanding.toFixed(4)} IQD outstanding`, { outstanding: outstanding.toFixed(4) });
    }
    await tx.supplierPaymentAllocation.create({ data: { paymentId: payment.id, invoiceId: a.invoiceId, amountIqd: a.amountIqd } });
  }
  await writeAudit(tx, { actorId: actor.id, action: 'supplier_payment.post', entityType: 'supplier_payment', entityId: payment.id, after: { supplierId: req.subjectId, amountIqd: p.amountIqd, allocations: p.allocations.length } });
  return payment.id;
}

/** Rejected payment requests create nothing. */
export async function rejectSupplierPaymentInTx(_tx: Tx, _req: ApprovalRequest): Promise<void> {
  return;
}
