import 'server-only';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { ACTIVE_PAYMENT_STATUSES } from './payments';

/**
 * Consolidated customer account statement (ISSUE B). Every order of one customer, in one ledger.
 *
 * Sign convention: balance = debits − credits. A positive balance means the customer still owes money; a negative
 * balance means the merchant owes the customer (overpayment or unapplied credit).
 *
 * Ledger rows (balance-affecting):
 *   INVOICE          debit  the change in grand total at each invoice revision (sum over revisions = current total)
 *   CREDIT_NOTE      credit a POSTED credit note (DRAFT and PENDING_APPROVAL do not count)
 *   PAYMENT          credit an active or reversed customer payment, on the day it was received
 *   PAYMENT_REVERSAL debit  the day a payment was reversed (approved maker–checker); REVERSAL_PENDING still counts
 *   COD_COLLECTION   credit COD the courier confirmed collecting from the customer on this order
 * Sub-lines (no effect on the balance):
 *   PAYMENT_ALLOCATION  how one payment was applied to one invoice, plus any unapplied remainder
 *   RETURN_NOTE         sales return reference (goods only; money moves only through a credit note)
 *
 * Authoritative balance (computed from the source tables, not from the ledger rows):
 *   Σ current ISSUED invoice grand totals − Σ POSTED credit notes − Σ COD collected − Σ active payment amounts
 * The statement reconciles when the ledger total equals this figure.
 */

export const STATEMENT_PERMISSIONS = [PERMISSIONS.PAYMENT_VIEW, PERMISSIONS.FINANCE_VIEW] as const;

/** Customer-level money is visible to payment viewers and finance viewers (either permission is enough). */
export function canViewStatement(actor: CurrentUser): boolean {
  return STATEMENT_PERMISSIONS.some((p) => actor.permissions.has(p));
}

export type StatementRowType = 'INVOICE' | 'CREDIT_NOTE' | 'PAYMENT' | 'PAYMENT_ALLOCATION' | 'PAYMENT_REVERSAL' | 'COD_COLLECTION' | 'RETURN_NOTE';

export type StatementRow = {
  date: string;
  type: StatementRowType;
  reference: string;
  parent: string | null;
  orderNumber: string | null;
  invoiceNumber: string | null;
  description: string;
  debit: string | null;
  credit: string | null;
  applied: string | null;
  balance: string | null;
  href: string | null;
  affectsBalance: boolean;
};

export type CustomerStatement = {
  customer: { id: string; name: string; phone: string };
  currency: 'IQD';
  period: { from: string | null; to: string | null };
  openingBalance: string;
  rows: StatementRow[];
  periodTotals: { debit: string; credit: string };
  closingBalance: string;
  allTimeBalance: string;
  authoritativeBalance: string;
  reconciles: boolean;
  difference: string;
  warnings: string[];
};

const TYPE_ORDER: Record<StatementRowType, number> = {
  INVOICE: 0,
  CREDIT_NOTE: 1,
  COD_COLLECTION: 2,
  PAYMENT: 3,
  PAYMENT_ALLOCATION: 4,
  PAYMENT_REVERSAL: 5,
  RETURN_NOTE: 6,
};

const BALANCE_TYPES: StatementRowType[] = ['INVOICE', 'CREDIT_NOTE', 'PAYMENT', 'PAYMENT_REVERSAL', 'COD_COLLECTION'];

type Draft = Omit<StatementRow, 'date' | 'debit' | 'credit' | 'applied' | 'balance'> & { at: Date; debit: bigint; credit: bigint; applied: bigint | null; seq: number };

function big(v: Prisma.Decimal | null | undefined): bigint {
  return v === null || v === undefined ? BigInt(0) : BigInt(v.toFixed(0));
}

function signedDelta(d: Draft): bigint {
  return d.debit - d.credit;
}

/** Date-only inputs are Asia/Baghdad calendar days (UTC+3, no DST). Empty or invalid input gives undefined. */
export function parseStatementDate(v: string | null | undefined, edge: 'start' | 'end'): Date | undefined {
  if (!v) return undefined;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(edge === 'start' ? `${s}T00:00:00.000+03:00` : `${s}T23:59:59.999+03:00`);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Reads ?from= and ?to= (Baghdad calendar days, inclusive). Rejects bad dates and an inverted range. */
export function statementRangeFromParams(sp: URLSearchParams): { from?: Date; to?: Date } {
  const fromRaw = sp.get('from');
  const toRaw = sp.get('to');
  const from = parseStatementDate(fromRaw, 'start');
  const to = parseStatementDate(toRaw, 'end');
  if (fromRaw && !from) throw errors.validation('Invalid from date');
  if (toRaw && !to) throw errors.validation('Invalid to date');
  if (from && to && from.getTime() > to.getTime()) throw errors.validation('From must be on or before to');
  return { from, to };
}

function baghdadDay(d: Date): string {
  return new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function getCustomerStatement(actor: CurrentUser, customerId: string, opts: { from?: Date; to?: Date } = {}): Promise<CustomerStatement> {
  if (!canViewStatement(actor)) throw errors.forbidden();
  const customer = await db.user.findUnique({
    where: { id: customerId },
    select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } },
  });
  if (!customer) throw errors.notFound('Customer not found');

  const [invoices, creditNotes, payments, collections, returns] = await Promise.all([
    db.salesInvoice.findMany({
      where: { order: { customerId } },
      orderBy: [{ orderId: 'asc' }, { revision: 'asc' }],
      select: { id: true, invoiceNumber: true, orderId: true, revision: true, status: true, grandTotal: true, issuedAt: true, order: { select: { orderNumber: true } } },
    }),
    db.creditNote.findMany({
      where: { customerId, status: 'POSTED' },
      select: { id: true, creditNoteNumber: true, amount: true, postedAt: true, createdAt: true, order: { select: { orderNumber: true } }, invoice: { select: { invoiceNumber: true } } },
    }),
    db.customerPayment.findMany({
      where: { customerId },
      orderBy: { receivedAt: 'asc' },
      select: {
        id: true,
        paymentNumber: true,
        method: true,
        status: true,
        amount: true,
        bankReference: true,
        receivedAt: true,
        reversedAt: true,
        orderId: true,
        order: { select: { orderNumber: true } },
        allocations: { select: { amount: true, invoice: { select: { id: true, invoiceNumber: true } } } },
      },
    }),
    db.courierShipment.findMany({
      where: { order: { customerId }, codCollected: { not: null } },
      select: { id: true, codCollected: true, codCollectedAt: true, handedOverAt: true, order: { select: { orderNumber: true } }, courier: { select: { name: true } } },
    }),
    db.salesReturn.findMany({
      where: { order: { customerId } },
      select: { id: true, returnNumber: true, status: true, requestedAt: true, receivedAt: true, order: { select: { orderNumber: true } } },
    }),
  ]);

  const drafts: Draft[] = [];
  let seq = 0;
  const push = (d: Omit<Draft, 'seq'>) => drafts.push({ ...d, seq: seq++ });

  // Invoices: one row per revision, carrying only the change from the previous revision.
  const lastGrand = new Map<string, bigint>();
  for (const inv of invoices) {
    const grand = big(inv.grandTotal);
    const prev = lastGrand.get(inv.orderId) ?? BigInt(0);
    lastGrand.set(inv.orderId, grand);
    const delta = grand - prev;
    if (delta === BigInt(0)) continue;
    push({
      at: inv.issuedAt,
      type: 'INVOICE',
      reference: inv.invoiceNumber,
      parent: null,
      orderNumber: inv.order.orderNumber,
      invoiceNumber: inv.invoiceNumber,
      description: inv.revision === 1 ? 'Invoice issued' : `Revision ${inv.revision} (${delta > BigInt(0) ? 'increase' : 'decrease'})`,
      debit: delta > BigInt(0) ? delta : BigInt(0),
      credit: delta < BigInt(0) ? -delta : BigInt(0),
      applied: null,
      affectsBalance: true,
      href: `/admin/sales/invoices/${inv.id}`,
    });
  }

  for (const cn of creditNotes) {
    push({
      at: cn.postedAt ?? cn.createdAt,
      type: 'CREDIT_NOTE',
      reference: cn.creditNoteNumber,
      parent: null,
      orderNumber: cn.order.orderNumber,
      invoiceNumber: cn.invoice.invoiceNumber,
      description: `Credit note against ${cn.invoice.invoiceNumber}`,
      debit: BigInt(0),
      credit: big(cn.amount),
      applied: null,
      affectsBalance: true,
      href: `/admin/sales/credit-notes/${cn.id}`,
    });
  }

  for (const p of payments) {
    const amount = big(p.amount);
    const method = p.method === 'BANK_TRANSFER' ? `Bank transfer${p.bankReference ? ` ${p.bankReference}` : ''}` : 'Cash';
    push({
      at: p.receivedAt,
      type: 'PAYMENT',
      reference: p.paymentNumber,
      parent: null,
      orderNumber: p.order.orderNumber,
      invoiceNumber: null,
      description: `${method}${p.status === 'REVERSED' ? ' (reversed)' : p.status === 'REVERSAL_PENDING' ? ' (reversal pending)' : ''}`,
      debit: BigInt(0),
      credit: amount,
      applied: null,
      affectsBalance: true,
      href: `/admin/sales/payments/${p.id}`,
    });
    let allocated = BigInt(0);
    for (const a of p.allocations) {
      const applied = big(a.amount);
      allocated += applied;
      push({
        at: p.receivedAt,
        type: 'PAYMENT_ALLOCATION',
        reference: `${p.paymentNumber} → ${a.invoice.invoiceNumber}`,
        parent: p.paymentNumber,
        orderNumber: p.order.orderNumber,
        invoiceNumber: a.invoice.invoiceNumber,
        description: `Applied to ${a.invoice.invoiceNumber}`,
        debit: BigInt(0),
        credit: BigInt(0),
        applied,
        affectsBalance: false,
        href: `/admin/sales/invoices/${a.invoice.id}`,
      });
    }
    if (amount > allocated) {
      push({
        at: p.receivedAt,
        type: 'PAYMENT_ALLOCATION',
        reference: `${p.paymentNumber} (unapplied)`,
        parent: p.paymentNumber,
        orderNumber: p.order.orderNumber,
        invoiceNumber: null,
        description: 'Unapplied remainder (customer credit on this order)',
        debit: BigInt(0),
        credit: BigInt(0),
        applied: amount - allocated,
        affectsBalance: false,
        href: `/admin/sales/payments/${p.id}`,
      });
    }
    if (p.status === 'REVERSED') {
      push({
        at: p.reversedAt ?? p.receivedAt,
        type: 'PAYMENT_REVERSAL',
        reference: p.paymentNumber,
        parent: null,
        orderNumber: p.order.orderNumber,
        invoiceNumber: null,
        description: 'Payment reversed (approved)',
        debit: amount,
        credit: BigInt(0),
        applied: null,
        affectsBalance: true,
        href: `/admin/sales/payments/${p.id}`,
      });
    }
  }

  for (const c of collections) {
    push({
      at: c.codCollectedAt ?? c.handedOverAt,
      type: 'COD_COLLECTION',
      reference: `COD ${c.order.orderNumber}`,
      parent: null,
      orderNumber: c.order.orderNumber,
      invoiceNumber: null,
      description: `COD collected by ${c.courier.name} (courier-confirmed)`,
      debit: BigInt(0),
      credit: big(c.codCollected),
      applied: null,
      affectsBalance: true,
      href: `/accounting/shipments/${c.id}`,
    });
  }

  for (const r of returns) {
    push({
      at: r.receivedAt ?? r.requestedAt,
      type: 'RETURN_NOTE',
      reference: r.returnNumber,
      parent: null,
      orderNumber: r.order.orderNumber,
      invoiceNumber: null,
      description: `Sales return (${r.status.toLowerCase()}); money moves only through a credit note`,
      debit: BigInt(0),
      credit: BigInt(0),
      applied: null,
      affectsBalance: false,
      href: `/admin/sales/returns/${r.id}`,
    });
  }

  drafts.sort((a, b) => a.at.getTime() - b.at.getTime() || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.reference.localeCompare(b.reference) || a.seq - b.seq);

  const fromMs = opts.from?.getTime();
  const toMs = opts.to?.getTime();
  let opening = BigInt(0);
  let allTime = BigInt(0);
  let periodDebit = BigInt(0);
  let periodCredit = BigInt(0);
  let running = BigInt(0);
  const rows: StatementRow[] = [];
  for (const d of drafts) {
    const t = d.at.getTime();
    if (d.affectsBalance) allTime += signedDelta(d);
    if (d.affectsBalance && fromMs !== undefined && t < fromMs) {
      opening += signedDelta(d);
      continue;
    }
    if (toMs !== undefined && t > toMs) continue;
    if (fromMs !== undefined && t < fromMs) continue;
    if (d.affectsBalance) {
      running += signedDelta(d);
      periodDebit += d.debit;
      periodCredit += d.credit;
    }
    rows.push({
      date: d.at.toISOString(),
      type: d.type,
      reference: d.reference,
      parent: d.parent,
      orderNumber: d.orderNumber,
      invoiceNumber: d.invoiceNumber,
      description: d.description,
      debit: d.affectsBalance ? d.debit.toString() : null,
      credit: d.affectsBalance ? d.credit.toString() : null,
      applied: d.applied === null ? null : d.applied.toString(),
      balance: d.affectsBalance ? (opening + running).toString() : null,
      href: d.href,
      affectsBalance: d.affectsBalance,
    });
  }
  // Opening balance also includes rows dated before `from` that were skipped above (they were added to `opening`).
  // Rows after `to` are not in the period, so the closing balance is opening + period movements.
  const closing = opening + running;

  // Authoritative balance from the source tables, independent of the ledger rows above.
  const [invoiceTotal, postedCredits, collected, activePaid] = await Promise.all([
    invoices.filter((i) => i.status === 'ISSUED').reduce((acc, i) => acc + big(i.grandTotal), BigInt(0)),
    db.creditNote.aggregate({ where: { customerId, status: 'POSTED' }, _sum: { amount: true } }),
    db.courierShipment.aggregate({ where: { order: { customerId } }, _sum: { codCollected: true } }),
    db.customerPayment.aggregate({ where: { customerId, status: { in: [...ACTIVE_PAYMENT_STATUSES] } }, _sum: { amount: true } }),
  ]);
  const authoritative = invoiceTotal - big(postedCredits._sum.amount) - big(collected._sum.codCollected) - big(activePaid._sum.amount);
  const difference = allTime - authoritative;

  const warnings: string[] = [];
  const collectedOrders = new Set(collections.map((c) => c.order.orderNumber));
  for (const p of payments) {
    if (p.status !== 'REVERSED' && collectedOrders.has(p.order.orderNumber)) {
      warnings.push(`${p.order.orderNumber} has both a customer payment (${p.paymentNumber}) and courier COD collected. Review: the same money may be counted twice.`);
    }
  }

  const name = customer.customerProfile?.legalName ?? customer.customerProfile?.displayName ?? customer.phone;
  return {
    customer: { id: customer.id, name, phone: customer.phone },
    currency: 'IQD',
    period: { from: opts.from ? opts.from.toISOString() : null, to: opts.to ? opts.to.toISOString() : null },
    openingBalance: opening.toString(),
    rows,
    periodTotals: { debit: periodDebit.toString(), credit: periodCredit.toString() },
    closingBalance: closing.toString(),
    allTimeBalance: allTime.toString(),
    authoritativeBalance: authoritative.toString(),
    reconciles: difference === BigInt(0),
    difference: difference.toString(),
    warnings: [...new Set(warnings)],
  };
}

/* ------------------------------------------------------------ CSV export */

/** Protects spreadsheet users from formula injection in free text (descriptions, references, names). Numbers are left alone. */
function csvCell(v: string | null | undefined): string {
  let s = v ?? '';
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function dayOf(iso: string): string {
  return baghdadDay(new Date(iso));
}

/** UTF-8 CSV with a byte order mark so Excel reads Arabic names correctly. Amounts are whole IQD values. */
export function statementToCsv(st: CustomerStatement): Buffer {
  const header = ['Date (Baghdad)', 'Type', 'Reference', 'Order', 'Invoice', 'Description', 'Debit (IQD)', 'Credit (IQD)', 'Applied to invoice (IQD)', 'Running balance (IQD)'];
  const lines: string[] = [];
  lines.push(['Customer', st.customer.name, st.customer.phone].map(csvCell).join(','));
  lines.push(['Period from', st.period.from ? dayOf(st.period.from) : '', 'to', st.period.to ? dayOf(st.period.to) : ''].map(csvCell).join(','));
  lines.push(['Sign', 'positive = customer owes; negative = merchant owes customer'].map(csvCell).join(','));
  lines.push(['Opening balance', '', '', '', '', '', '', '', '', st.openingBalance].map(csvCell).join(','));
  lines.push(header.map(csvCell).join(','));
  for (const r of st.rows) {
    lines.push(
      [dayOf(r.date), r.type, r.reference, r.orderNumber ?? '', r.invoiceNumber ?? '', r.description, r.debit ?? '', r.credit ?? '', r.applied ?? '', r.balance ?? '']
        .map(csvCell)
        .join(','),
    );
  }
  lines.push(['Period totals', '', '', '', '', '', st.periodTotals.debit, st.periodTotals.credit, '', st.closingBalance].map(csvCell).join(','));
  lines.push(['Authoritative balance', '', '', '', '', st.reconciles ? 'Reconciled' : `NOT reconciled (difference ${st.difference})`, '', '', '', st.authoritativeBalance].map(csvCell).join(','));
  const body = lines.join('\r\n') + '\r\n';
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
}
