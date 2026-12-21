import 'server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { PurchaseOrderStatus } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { convertToIqd } from './costing';
import { SUPPLIER_CURRENCIES } from './suppliers';

/**
 * Purchase orders (PUR): create, submit, approve (maker-checker), cancel, landed-cost expenses.
 * - Each PO stores the FX rate used when it was created (historical snapshot). Later rate changes never alter it.
 * - Approval is by purchase.approve, never by the creator.
 * - Landed-cost expenses can only change before the first goods receipt, so receipts use one consistent unit cost.
 */

const decimalText = (max: number) => z.string().trim().regex(new RegExp(`^\\d+(\\.\\d{1,${max}})?$`), 'Enter a non-negative decimal number');

export const poLineSchema = z.object({
  skuCode: z.string().trim().min(1).max(64),
  qtyOrdered: z.number().int().min(1).max(100_000),
  unitCost: decimalText(4),
  discount: decimalText(4).optional(),
});

export const poCreateSchema = z.object({
  supplierId: z.string().uuid(),
  currency: z.enum(SUPPLIER_CURRENCIES),
  fxRateToIqd: decimalText(6),
  orderDate: z.coerce.date(),
  expectedDate: z.coerce.date().nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  lines: z.array(poLineSchema).min(1).max(200),
});

export type PoCreateInput = z.infer<typeof poCreateSchema>;

/** Parses "SKU,QTY,UNIT_COST" lines for the purchase order form. */
export function parsePoLinesText(text: string): Array<{ skuCode: string; qtyOrdered: number; unitCost: string }> {
  const rows: Array<{ skuCode: string; qtyOrdered: number; unitCost: string }> = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[,\t ]+/);
    if (parts.length !== 3) throw errors.validation(`Line ${index + 1}: use "SKU,QUANTITY,UNIT_COST"`);
    rows.push({ skuCode: parts[0]!, qtyOrdered: Number(parts[1]), unitCost: parts[2]! });
  }
  if (rows.length === 0) throw errors.validation("Enter at least one line");
  return rows;
}

export const expenseSchema = z.object({
  type: z.enum(['FREIGHT', 'CUSTOMS', 'ACQUISITION']),
  currency: z.enum(SUPPLIER_CURRENCIES),
  amountForeign: decimalText(4),
  rateToIqd: decimalText(6),
  allocation: z.enum(['ITEM_VALUE', 'QUANTITY', 'WEIGHT']).default('ITEM_VALUE'),
  description: z.string().trim().max(255).nullable().optional(),
});

function requirePerm(actor: CurrentUser, permission: string) {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

function newNumber(prefix: string, now = new Date()) {
  return `${prefix}-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

async function loadPo(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const po = await tx.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: 'asc' } }, expenses: true, receipts: { select: { id: true } } } });
  if (!po) throw errors.notFound('Purchase order not found');
  return po;
}

export async function createPurchaseOrder(actor: CurrentUser, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = poCreateSchema.parse(raw);
  return db.$transaction((tx) => createPurchaseOrderInTx(tx, actor, input, ip));
}

/** Creates a draft PO inside the caller's transaction. Used directly by RFQ awards so both happen atomically. */
export async function createPurchaseOrderInTx(tx: Tx, actor: CurrentUser, input: PoCreateInput, ip: string | null) {
  const rate = input.currency === 'IQD' ? '1' : input.fxRateToIqd;
  if (input.currency === 'IQD' && Number(input.fxRateToIqd) !== 1) {
    throw errors.validation('IQD purchases use a rate of 1');
  }
  if (Number(rate) <= 0) throw errors.validation('Exchange rate must be greater than zero');
  const codes = input.lines.map((l) => l.skuCode.trim().toUpperCase());
  if (new Set(codes).size !== codes.length) throw errors.validation('Each SKU can appear only once on a purchase order');
  for (const l of input.lines) {
    if (l.discount !== undefined && Number(l.discount) > Number(l.unitCost)) throw errors.validation(`Discount cannot exceed unit cost for ${l.skuCode}`);
  }

  const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier || supplier.status !== 'ACTIVE') throw errors.validation('Supplier is not active');
  const skus = await tx.sku.findMany({ where: { sku: { in: codes }, deletedAt: null }, select: { id: true, sku: true } });
  const missing = codes.filter((c) => !skus.some((s) => s.sku === c));
  if (missing.length) throw errors.validation(`Unknown SKU: ${missing.join(', ')}`);
  const idBy = new Map(skus.map((s) => [s.sku, s.id]));
  const po = await tx.purchaseOrder.create({
    data: {
      poNumber: newNumber('PO'),
      supplierId: supplier.id,
      status: 'DRAFT',
      currency: input.currency,
      fxRateToIqd: rate,
      orderDate: input.orderDate,
      expectedDate: input.expectedDate ?? null,
      note: input.note ?? null,
      createdById: actor.id,
      lines: {
        create: input.lines.map((l, i) => ({
          lineNo: i + 1,
          skuId: idBy.get(l.skuCode.trim().toUpperCase())!,
          qtyOrdered: l.qtyOrdered,
          unitCost: l.unitCost,
          discount: l.discount ?? '0',
        })),
      },
    },
  });
  await writeAudit(tx, { actorId: actor.id, action: 'purchase_order.create', entityType: 'purchase_order', entityId: po.id, after: { poNumber: po.poNumber, lines: input.lines.length, currency: input.currency, fxRateToIqd: rate }, ip });
  return po;
}

export async function submitPurchaseOrder(actor: CurrentUser, id: string, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  return db.$transaction(async (tx) => {
    const po = await loadPo(tx, id);
    if (po.status !== 'DRAFT') throw errors.conflict('Only draft purchase orders can be submitted');
    if (po.lines.length === 0) throw errors.validation('A purchase order needs at least one line');
    const updated = await tx.purchaseOrder.update({ where: { id }, data: { status: 'PENDING_APPROVAL', version: { increment: 1 } } });
    await writeAudit(tx, { actorId: actor.id, action: 'purchase_order.submit', entityType: 'purchase_order', entityId: id, ip });
    return updated;
  });
}

/** Maker-checker: the approver must hold purchase.approve and must not be the creator. */
export async function decidePurchaseOrder(actor: CurrentUser, id: string, input: { approve: boolean; reason: string }, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_APPROVE);
  return db.$transaction(async (tx) => {
    const po = await loadPo(tx, id);
    if (po.status !== 'PENDING_APPROVAL') throw errors.conflict('This purchase order is not waiting for approval');
    if (po.createdById === actor.id) throw errors.forbidden('The creator cannot approve their own purchase order');
    const now = new Date();
    const updated = await tx.purchaseOrder.update({
      where: { id },
      data: input.approve
        ? { status: 'APPROVED', approvedById: actor.id, approvedAt: now, version: { increment: 1 } }
        : { status: 'DRAFT', version: { increment: 1 } },
    });
    await writeAudit(tx, { actorId: actor.id, action: input.approve ? 'purchase_order.approve' : 'purchase_order.reject', entityType: 'purchase_order', entityId: id, reason: input.reason, ip });
    return updated;
  });
}

export async function cancelPurchaseOrder(actor: CurrentUser, id: string, reason: string, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  if (reason.trim().length < 3) throw errors.validation('A cancellation reason is required');
  return db.$transaction(async (tx) => {
    const po = await loadPo(tx, id);
    const cancellable: PurchaseOrderStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'];
    if (!cancellable.includes(po.status)) throw errors.conflict('Only orders that have not been received can be cancelled');
    if (po.receipts.length > 0) throw errors.conflict('An order with goods receipts cannot be cancelled');
    const updated = await tx.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
    await writeAudit(tx, { actorId: actor.id, action: 'purchase_order.cancel', entityType: 'purchase_order', entityId: id, reason, ip });
    return updated;
  });
}

export async function addPurchaseExpense(actor: CurrentUser, poId: string, raw: unknown, ip: string | null) {
  requirePerm(actor, PERMISSIONS.PURCHASE_MANAGE);
  const input = expenseSchema.parse(raw);
  const rate = input.currency === 'IQD' ? '1' : input.rateToIqd;
  return db.$transaction(async (tx) => {
    const po = await loadPo(tx, poId);
    if (po.status === 'CANCELLED' || po.status === 'RECEIVED') throw errors.conflict('Expenses cannot be added to a closed purchase order');
    if (po.receipts.length > 0) throw errors.conflict('Landed-cost expenses are locked once goods have been received');
    const amountIqd = convertToIqd(input.amountForeign, rate);
    const expense = await tx.purchaseExpense.create({
      data: {
        purchaseOrderId: poId,
        type: input.type,
        currency: input.currency,
        amountForeign: input.amountForeign,
        rateToIqd: rate,
        amountIqd: amountIqd.toFixed(4),
        allocation: input.allocation,
        description: input.description ?? null,
      },
    });
    await writeAudit(tx, { actorId: actor.id, action: 'purchase_order.expense', entityType: 'purchase_order', entityId: poId, after: { type: input.type, amountIqd: amountIqd.toFixed(4) }, ip });
    return expense;
  });
}

export async function getPurchaseOrder(actor: CurrentUser, id: string) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const po = await db.purchaseOrder.findUnique({
    where: { id },
    include: {
      supplier: { select: { id: true, supplierNumber: true, nameEn: true } },
      lines: { orderBy: { lineNo: 'asc' }, include: { sku: { select: { sku: true, nameEn: true } } } },
      expenses: { orderBy: { createdAt: 'asc' } },
      receipts: { orderBy: { receivedAt: 'asc' }, include: { lines: true } },
      supplierInvoices: { select: { id: true, supplierInvoiceNo: true, amountIqd: true } },
    },
  });
  if (!po) throw errors.notFound('Purchase order not found');
  return po;
}

export async function listPurchaseOrders(actor: CurrentUser, params: { status?: PurchaseOrderStatus; page: number; pageSize: number }) {
  requirePerm(actor, PERMISSIONS.PURCHASE_VIEW);
  const where = params.status ? { status: params.status } : {};
  const [rows, total] = await Promise.all([
    db.purchaseOrder.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (params.page - 1) * params.pageSize, take: params.pageSize, include: { supplier: { select: { nameEn: true } }, _count: { select: { lines: true } } } }),
    db.purchaseOrder.count({ where }),
  ]);
  return { rows, total };
}
