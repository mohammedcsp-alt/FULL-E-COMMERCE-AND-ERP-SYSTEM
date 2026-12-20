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
 * Credit Notes (SAL-08, D-SAL-05). An independent document linked to one ISSUED invoice revision. The invoice is never
 * changed. Credited amounts accumulate across POSTED and PENDING_APPROVAL notes, so the total and each SKU can never
 * exceed what was invoiced. Posting happens only after a second person approves (maker–checker, see approvals.ts).
 *
 * Balance effect: a posted note reduces the customer's outstanding balance, which is derived from invoices, credit notes,
 * and payments. No separate balance ledger is written (no parallel customer balance system).
 */

export type CreditLineInput = { sku: string; qty: number; amount: string };

type InvoiceLine = { sku: string; title: string; unitPrice: string; qty: number; lineTotal: string };
type StoredLine = { sku: string; title: string; qty: number; amount: string };

export function parseCreditLines(raw: unknown): StoredLine[] {
  return Array.isArray(raw) ? (raw as StoredLine[]) : [];
}

/** Amounts already credited against an invoice, excluding one note (used when re-checking that note). */
async function creditedSoFar(tx: Tx, invoiceId: string, excludeNoteId?: string) {
  const notes = await tx.creditNote.findMany({
    where: { salesInvoiceId: invoiceId, status: { in: ['POSTED', 'PENDING_APPROVAL'] }, ...(excludeNoteId ? { id: { not: excludeNoteId } } : {}) },
    select: { amount: true, lines: true },
  });
  let total = new Prisma.Decimal(0);
  const bySku = new Map<string, { qty: number; amount: Prisma.Decimal }>();
  for (const n of notes) {
    total = total.add(n.amount);
    for (const l of parseCreditLines(n.lines)) {
      const cur = bySku.get(l.sku) ?? { qty: 0, amount: new Prisma.Decimal(0) };
      bySku.set(l.sku, { qty: cur.qty + l.qty, amount: cur.amount.add(l.amount) });
    }
  }
  return { total, bySku };
}

/** Validates lines against the invoice and the amounts already credited. Throws a validation error on any breach. */
function checkLines(invoice: { grandTotal: Prisma.Decimal; lines: unknown; status: string }, lines: CreditLineInput[], credited: Awaited<ReturnType<typeof creditedSoFar>>): { total: Prisma.Decimal; stored: StoredLine[] } {
  if (invoice.status !== 'ISSUED') throw errors.validation('Credit notes apply only to the current invoice revision');
  if (lines.length === 0) throw errors.validation('Add at least one line');
  const invoiceLines = (invoice.lines as unknown as InvoiceLine[]) ?? [];
  const seen = new Set<string>();
  let total = new Prisma.Decimal(0);
  const stored: StoredLine[] = [];
  for (const l of lines) {
    if (seen.has(l.sku)) throw errors.validation(`Line ${l.sku} appears twice`);
    seen.add(l.sku);
    const src = invoiceLines.find((x) => x.sku === l.sku);
    if (!src) throw errors.validation(`${l.sku} is not on this invoice`);
    if (!Number.isInteger(l.qty) || l.qty < 1) throw errors.validation(`Quantity for ${l.sku} must be a whole number of at least 1`);
    const prior = credited.bySku.get(l.sku) ?? { qty: 0, amount: new Prisma.Decimal(0) };
    if (l.qty > src.qty - prior.qty) throw errors.validation(`Only ${src.qty - prior.qty} unit(s) of ${l.sku} remain creditable`);
    const amount = parseIqdAmount(l.amount);
    if (!amount || amount.lte(0)) throw errors.validation(`Amount for ${l.sku} must be a positive whole IQD value`);
    const remaining = new Prisma.Decimal(src.lineTotal).sub(prior.amount);
    if (amount.gt(remaining)) throw errors.validation(`Amount for ${l.sku} exceeds the creditable ${remaining.toFixed(0)} IQD`);
    total = total.add(amount);
    stored.push({ sku: l.sku, title: src.title, qty: l.qty, amount: amount.toFixed(0) });
  }
  const remainingTotal = invoice.grandTotal.sub(credited.total);
  if (total.gt(remainingTotal)) throw errors.validation(`Total exceeds the creditable ${remainingTotal.toFixed(0)} IQD on this invoice`);
  return { total, stored };
}

async function nextCreditNoteNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('credit_note_seq') AS n`;
  return `CN-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

/**
 * Creates a DRAFT inside the caller's transaction. `sourceKey` makes creation idempotent: a retry with the same key
 * returns the existing note instead of creating a second one (enforced by the unique index on credit_notes.sourceKey).
 * Callers that need to link the note elsewhere (returns) must call this inside the same transaction as that link.
 */
export async function createCreditNoteDraftInTx(
  tx: Tx,
  actor: CurrentUser,
  input: { invoiceId: string; reason: string; lines: CreditLineInput[]; sourceKey?: string },
) {
  if (!actor.permissions.has(PERMISSIONS.CREDIT_NOTE_MANAGE)) throw errors.forbidden();
  const reason = input.reason.trim();
  if (reason.length < 3) throw errors.validation('Give a reason (at least 3 characters)');
  if (input.sourceKey) {
    const existing = await tx.creditNote.findUnique({ where: { sourceKey: input.sourceKey } });
    if (existing) return existing;
  }
  await tx.$queryRaw`SELECT "id" FROM "sales_invoices" WHERE "id" = ${input.invoiceId}::uuid FOR UPDATE`;
  const inv = await tx.salesInvoice.findUnique({ where: { id: input.invoiceId } });
  if (!inv) throw errors.notFound('Invoice not found');
  const credited = await creditedSoFar(tx, inv.id);
  const { total, stored } = checkLines(inv, input.lines, credited);
  const note = await tx.creditNote.create({
    data: {
      creditNoteNumber: await nextCreditNoteNumber(tx),
      sourceKey: input.sourceKey ?? null,
      salesInvoiceId: inv.id,
      orderId: inv.orderId,
      customerId: (await tx.order.findUniqueOrThrow({ where: { id: inv.orderId }, select: { customerId: true } })).customerId,
      status: 'DRAFT',
      currency: inv.currency,
      amount: total,
      reason,
      lines: stored as unknown as Prisma.InputJsonValue,
      createdById: actor.id,
    },
  });
  await writeAudit(tx, { actorId: actor.id, action: 'credit_note.draft', entityType: 'credit_note', entityId: note.id, after: { invoiceId: inv.id, amount: total.toFixed(0) }, reason });
  return note;
}

/** Standalone draft creation. `idempotencyKey` (from the request header) makes retries safe. */
export async function createCreditNoteDraft(actor: CurrentUser, input: { invoiceId: string; reason: string; lines: CreditLineInput[]; idempotencyKey?: string }) {
  const sourceKey = input.idempotencyKey ? `idem:${actor.id}:${input.idempotencyKey}`.slice(0, 120) : undefined;
  try {
    return await db.$transaction((tx) => createCreditNoteDraftInTx(tx, actor, { ...input, sourceKey }));
  } catch (e) {
    // Two parallel requests with the same key: the loser hits the unique index on sourceKey. Return the winner's note.
    if (sourceKey && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const existing = await db.creditNote.findUnique({ where: { sourceKey } });
      if (existing) return existing;
    }
    throw e;
  }
}

/** Submits a DRAFT for a second person's decision. Creates exactly one approval request per note. */
export async function submitCreditNote(actor: CurrentUser, noteId: string) {
  if (!actor.permissions.has(PERMISSIONS.CREDIT_NOTE_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const note = await tx.creditNote.findUnique({ where: { id: noteId } });
    if (!note) throw errors.notFound('Credit note not found');
    if (note.status !== 'DRAFT') throw errors.conflict('Only a draft can be submitted');
    await tx.$queryRaw`SELECT "id" FROM "sales_invoices" WHERE "id" = ${note.salesInvoiceId}::uuid FOR UPDATE`;
    const inv = await tx.salesInvoice.findUniqueOrThrow({ where: { id: note.salesInvoiceId } });
    const credited = await creditedSoFar(tx, inv.id, note.id);
    checkLines(inv, parseCreditLines(note.lines).map((l) => ({ sku: l.sku, qty: l.qty, amount: l.amount })), credited);
    const req = await createApprovalRequestInTx(tx, {
      kind: 'CREDIT_NOTE_POST',
      subjectType: 'credit_note',
      subjectId: note.id,
      payload: { amount: note.amount.toFixed(0), invoiceId: inv.id },
      reason: note.reason,
      makerId: actor.id,
      idempotencyKey: `credit-note-post:${note.id}`,
    });
    return tx.creditNote.update({ where: { id: note.id }, data: { status: 'PENDING_APPROVAL', approvalRequestId: req.id } });
  });
}

/** Called by the approval service inside the checker's transaction. Re-checks eligibility before posting. */
export async function postCreditNoteInTx(tx: Tx, noteId: string, actorId: string): Promise<string> {
  const note = await tx.creditNote.findUnique({ where: { id: noteId } });
  if (!note) throw errors.notFound('Credit note not found');
  if (note.status !== 'PENDING_APPROVAL') throw errors.conflict('Credit note is not awaiting approval');
  await tx.$queryRaw`SELECT "id" FROM "sales_invoices" WHERE "id" = ${note.salesInvoiceId}::uuid FOR UPDATE`;
  const inv = await tx.salesInvoice.findUniqueOrThrow({ where: { id: note.salesInvoiceId } });
  const credited = await creditedSoFar(tx, inv.id, note.id);
  checkLines(inv, parseCreditLines(note.lines).map((l) => ({ sku: l.sku, qty: l.qty, amount: l.amount })), credited);
  await tx.creditNote.update({ where: { id: note.id }, data: { status: 'POSTED', postedAt: new Date() } });
  await writeAudit(tx, { actorId, action: 'credit_note.posted', entityType: 'credit_note', entityId: note.id, after: { amount: note.amount.toFixed(0), invoiceId: inv.id } });
  return note.id;
}

export async function rejectCreditNoteInTx(tx: Tx, noteId: string): Promise<void> {
  await tx.creditNote.update({ where: { id: noteId }, data: { status: 'REJECTED' } });
}

export async function listCreditNotes(input: { q: string; status: '' | 'DRAFT' | 'PENDING_APPROVAL' | 'POSTED' | 'REJECTED'; page: number; pageSize: number }) {
  const where: Prisma.CreditNoteWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { OR: [{ creditNoteNumber: { contains: input.q, mode: 'insensitive' } }, { invoice: { invoiceNumber: { contains: input.q, mode: 'insensitive' } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.creditNote.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { invoice: { select: { invoiceNumber: true } }, customer: { select: { phone: true } } },
    }),
    db.creditNote.count({ where }),
  ]);
  return {
    total,
    items: rows.map((n) => ({
      id: n.id,
      creditNoteNumber: n.creditNoteNumber,
      status: n.status,
      invoiceNumber: n.invoice.invoiceNumber,
      customerPhone: n.customer.phone,
      amount: n.amount.toFixed(0),
      createdAt: n.createdAt,
    })),
  };
}

export async function getCreditNote(id: string) {
  const n = await db.creditNote.findUnique({
    where: { id },
    include: {
      invoice: { select: { id: true, invoiceNumber: true, grandTotal: true, status: true } },
      customer: { select: { phone: true } },
      createdBy: { select: { id: true } },
      order: { select: { orderNumber: true } },
    },
  });
  if (!n) throw errors.notFound('Credit note not found');
  const approval = n.approvalRequestId ? await db.approvalRequest.findUnique({ where: { id: n.approvalRequestId }, select: { id: true, status: true, makerId: true, checkerId: true, decidedAt: true, decisionReason: true, resultRef: true } }) : null;
  return {
    id: n.id,
    creditNoteNumber: n.creditNoteNumber,
    status: n.status,
    amount: n.amount.toFixed(0),
    currency: n.currency,
    reason: n.reason,
    lines: parseCreditLines(n.lines),
    createdAt: n.createdAt,
    postedAt: n.postedAt,
    invoice: { id: n.invoice.id, invoiceNumber: n.invoice.invoiceNumber, grandTotal: n.invoice.grandTotal.toFixed(0), status: n.invoice.status },
    orderNumber: n.order.orderNumber,
    customerPhone: n.customer.phone,
    makerId: n.createdBy.id,
    approval,
  };
}
