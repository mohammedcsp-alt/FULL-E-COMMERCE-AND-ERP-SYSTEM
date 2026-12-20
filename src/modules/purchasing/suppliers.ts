import 'server-only';
import { z } from 'zod';
import type { Prisma, SupplierStatus } from '@prisma/client';
import { db } from '@/lib/db';
import { AppError, errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';

/**
 * PUR-01 Suppliers: registration, profile maintenance, and supplier–SKU relationships.
 * Every write runs in one transaction with its audit row. Existing SKUs are reused; this module never creates products.
 */

export const SUPPLIER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export const SUPPLIER_CURRENCIES = ['IQD', 'USD', 'EUR', 'CNY', 'TRY', 'AED'] as const;

const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(max).optional());

export const supplierInputSchema = z.object({
  nameAr: z.string().trim().min(2).max(255),
  nameEn: z.string().trim().min(2).max(255),
  contactName: optionalText(160),
  phone: optionalText(40),
  email: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().email().max(255).optional(),
  ),
  address: optionalText(500),
  country: optionalText(80),
  defaultCurrency: z.enum(SUPPLIER_CURRENCIES).default('IQD'),
  paymentTermsDays: z.number().int().min(0).max(365).default(0),
});
export type SupplierInput = z.infer<typeof supplierInputSchema>;

export const supplierUpdateSchema = supplierInputSchema.partial().extend({
  status: z.enum(SUPPLIER_STATUSES).optional(),
});

export const skuLinkSchema = z.object({
  skuId: z.string().uuid(),
  supplierSkuCode: optionalText(80),
  leadTimeDays: z.number().int().min(0).max(365).default(0),
  lastUnitCost: z
    .preprocess((v) => (v === '' || v === null ? undefined : v), z.union([z.string(), z.number()]).optional())
    .refine((v) => v === undefined || (/^\d+(\.\d{1,4})?$/.test(String(v))), 'Unit cost must be a non-negative number with at most 4 decimals')
    .transform((v) => (v === undefined ? undefined : String(v))),
  lastCurrency: z.enum(SUPPLIER_CURRENCIES).optional(),
});
export type SkuLinkInput = z.infer<typeof skuLinkSchema>;

function requireView(actor: CurrentUser): void {
  if (!actor.permissions.has(PERMISSIONS.PURCHASE_VIEW)) throw errors.forbidden();
}
function requireManage(actor: CurrentUser): void {
  if (!actor.permissions.has(PERMISSIONS.PURCHASE_MANAGE)) throw errors.forbidden();
}

async function nextSupplierNumber(tx: Prisma.TransactionClient): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('supplier_seq') AS n`;
  return `SUP-${String(Number(rows[0].n)).padStart(6, '0')}`;
}

export async function createSupplier(actor: CurrentUser, raw: unknown) {
  requireManage(actor);
  const input = supplierInputSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const supplierNumber = await nextSupplierNumber(tx);
    const supplier = await tx.supplier.create({ data: { ...input, supplierNumber } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'supplier.create',
      entityType: 'supplier',
      entityId: supplier.id,
      after: { supplierNumber, nameEn: supplier.nameEn, defaultCurrency: supplier.defaultCurrency },
    });
    return supplier;
  });
}

export async function updateSupplier(actor: CurrentUser, id: string, raw: unknown, reason?: string | null) {
  requireManage(actor);
  const input = supplierUpdateSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const before = await tx.supplier.findUnique({ where: { id } });
    if (!before) throw errors.notFound();
    const after = await tx.supplier.update({ where: { id }, data: input });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'supplier.update',
      entityType: 'supplier',
      entityId: id,
      before: pick(before, Object.keys(input)),
      after: pick(after, Object.keys(input)),
      reason: reason ?? null,
    });
    return after;
  });
}

function pick(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = obj[k];
  return out;
}

export async function listSuppliers(actor: CurrentUser, params: { q?: string; status?: SupplierStatus | ''; page: number; pageSize: number }) {
  requireView(actor);
  const q = (params.q ?? '').trim();
  const where: Prisma.SupplierWhereInput = {
    ...(params.status ? { status: params.status } : {}),
    ...(q
      ? {
          OR: [
            { supplierNumber: { contains: q, mode: 'insensitive' } },
            { nameEn: { contains: q, mode: 'insensitive' } },
            { nameAr: { contains: q, mode: 'insensitive' } },
            { contactName: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    db.supplier.findMany({
      where,
      orderBy: [{ nameEn: 'asc' }, { id: 'asc' }],
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      include: { _count: { select: { skuLinks: true } } },
    }),
    db.supplier.count({ where }),
  ]);
  return {
    items: items.map((s) => ({
      id: s.id,
      supplierNumber: s.supplierNumber,
      nameAr: s.nameAr,
      nameEn: s.nameEn,
      contactName: s.contactName,
      phone: s.phone,
      defaultCurrency: s.defaultCurrency,
      paymentTermsDays: s.paymentTermsDays,
      status: s.status,
      skuCount: s._count.skuLinks,
    })),
    total,
  };
}

export async function getSupplier(actor: CurrentUser, id: string) {
  requireView(actor);
  const supplier = await db.supplier.findUnique({
    where: { id },
    include: {
      skuLinks: { include: { sku: { select: { id: true, sku: true, nameEn: true, nameAr: true, active: true } } }, orderBy: { createdAt: 'asc' } },
    },
  });
  if (!supplier) throw errors.notFound();
  return supplier;
}

/** Links an existing SKU to a supplier. Re-linking updates the terms (upsert on the supplier–SKU pair). */
export async function linkSupplierSku(actor: CurrentUser, supplierId: string, raw: unknown) {
  requireManage(actor);
  const input = skuLinkSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, status: true } });
    if (!supplier) throw errors.notFound();
    if (supplier.status !== 'ACTIVE') throw new AppError('CONFLICT', 'Inactive suppliers cannot receive new SKU links');
    const sku = await tx.sku.findFirst({ where: { id: input.skuId, deletedAt: null }, select: { id: true, sku: true } });
    if (!sku) throw errors.notFound();
    const existing = await tx.supplierSkuLink.findUnique({ where: { supplierId_skuId: { supplierId, skuId: sku.id } } });
    const data = {
      supplierSkuCode: input.supplierSkuCode ?? null,
      leadTimeDays: input.leadTimeDays,
      lastUnitCost: input.lastUnitCost ?? null,
      lastCurrency: input.lastCurrency ?? null,
    };
    const link = await tx.supplierSkuLink.upsert({
      where: { supplierId_skuId: { supplierId, skuId: sku.id } },
      create: { supplierId, skuId: sku.id, ...data },
      update: data,
    });
    await writeAudit(tx, {
      actorId: actor.id,
      action: existing ? 'supplier.sku_link.update' : 'supplier.sku_link.create',
      entityType: 'supplier',
      entityId: supplierId,
      before: existing ? { leadTimeDays: existing.leadTimeDays, lastUnitCost: existing.lastUnitCost?.toString() ?? null } : undefined,
      after: { sku: sku.sku, leadTimeDays: link.leadTimeDays, lastUnitCost: link.lastUnitCost?.toString() ?? null, lastCurrency: link.lastCurrency },
    });
    return link;
  });
}
