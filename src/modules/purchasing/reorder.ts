import 'server-only';
import { z } from 'zod';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';
import { availableOf } from '@/modules/inventory/inventory';
import { createPurchaseRequestInTx } from './requests';

/**
 * Reorder suggestions (suggestions only: nothing is ordered automatically).
 * For each SKU with a reorder level, net position = available + units on open purchase orders − unmet backorder units.
 * When net position is at or below the reorder level, the suggested quantity brings it back to level + reorder quantity.
 * Units on purchase requests that are not yet ordered are not counted, so a suggestion can repeat until those are
 * converted. Supplier choice: the active supplier link with the lowest last unit cost.
 */

export const reorderSettingsSchema = z
  .object({
    reorderLevel: z.number().int().min(0).max(1_000_000).nullable(),
    reorderQty: z.number().int().min(0).max(1_000_000).nullable(),
  })
  .refine((v) => (v.reorderLevel === null) === (v.reorderQty === null), { message: 'Set both the reorder level and the reorder quantity, or clear both' });

export async function setReorderSettings(actor: CurrentUser, skuCode: string, raw: unknown, ip: string | null) {
  if (!actor.permissions.has(PERMISSIONS.PURCHASE_MANAGE)) throw errors.forbidden();
  const input = reorderSettingsSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const sku = await tx.sku.findUnique({ where: { sku: skuCode.trim().toUpperCase() }, select: { id: true, sku: true, reorderLevel: true, reorderQty: true } });
    if (!sku) throw errors.notFound('SKU not found');
    const updated = await tx.sku.update({ where: { id: sku.id }, data: { reorderLevel: input.reorderLevel, reorderQty: input.reorderQty } });
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'sku.reorder_settings',
      entityType: 'sku',
      entityId: sku.id,
      before: { reorderLevel: sku.reorderLevel, reorderQty: sku.reorderQty },
      after: { reorderLevel: input.reorderLevel, reorderQty: input.reorderQty },
      ip,
    });
    return updated;
  });
}

export type ReorderRow = {
  skuId: string;
  sku: string;
  nameEn: string;
  physical: number;
  reserved: number;
  available: number;
  onOrder: number;
  unmetBackorders: number;
  netPosition: number;
  reorderLevel: number;
  reorderQty: number;
  suggestedQty: number;
  supplier: { id: string; nameEn: string; lastUnitCost: string | null; currency: string | null } | null;
};

/** Computes suggestions for every SKU that has reorder settings. Read-only. */
export async function computeReorderSuggestions(tx: Pick<Tx, 'sku' | 'inventoryBalance' | 'purchaseOrderLine' | 'backorder' | 'supplierSkuLink'> = db): Promise<ReorderRow[]> {
  const skus = await tx.sku.findMany({ where: { deletedAt: null, reorderLevel: { not: null } }, select: { id: true, sku: true, nameEn: true, reorderLevel: true, reorderQty: true } });
  if (skus.length === 0) return [];
  const ids = skus.map((s) => s.id);
  const [balances, openLines, backorders, links] = await Promise.all([
    tx.inventoryBalance.findMany({ where: { skuId: { in: ids } } }),
    tx.purchaseOrderLine.findMany({
      where: { skuId: { in: ids }, purchaseOrder: { status: { in: ['APPROVED', 'PARTIALLY_RECEIVED'] } } },
      select: { skuId: true, qtyOrdered: true, qtyReceived: true },
    }),
    tx.backorder.findMany({
      where: { skuId: { in: ids }, status: { in: ['OPEN', 'PARTIALLY_ALLOCATED'] } },
      select: { skuId: true, qtyRequested: true, qtyAllocated: true, qtyFulfilled: true, qtyCancelled: true },
    }),
    tx.supplierSkuLink.findMany({
      where: { skuId: { in: ids }, supplier: { status: 'ACTIVE' } },
      include: { supplier: { select: { id: true, nameEn: true } } },
      orderBy: [{ lastUnitCost: 'asc' }, { leadTimeDays: 'asc' }],
    }),
  ]);
  const balBy = new Map(balances.map((b) => [b.skuId, b]));
  const rows: ReorderRow[] = [];
  for (const s of skus) {
    const b = balBy.get(s.id);
    const physical = b?.physicalOnHand ?? 0;
    const reserved = b?.reservedQty ?? 0;
    const available = availableOf(physical, reserved);
    const onOrder = openLines.filter((l) => l.skuId === s.id).reduce((a, l) => a + Math.max(0, l.qtyOrdered - l.qtyReceived), 0);
    const unmet = backorders
      .filter((k) => k.skuId === s.id)
      .reduce((a, k) => a + Math.max(0, k.qtyRequested - k.qtyAllocated - k.qtyFulfilled - k.qtyCancelled), 0);
    const net = available + onOrder - unmet;
    const level = s.reorderLevel ?? 0;
    const target = level + (s.reorderQty ?? 0);
    const suggestedQty = net <= level ? Math.max(0, target - net) : 0;
    if (net > level) continue; // only SKUs at or below the reorder level
    const link = links.find((l) => l.skuId === s.id && l.lastUnitCost !== null) ?? links.find((l) => l.skuId === s.id) ?? null;
    rows.push({
      skuId: s.id,
      sku: s.sku,
      nameEn: s.nameEn,
      physical,
      reserved,
      available,
      onOrder,
      unmetBackorders: unmet,
      netPosition: net,
      reorderLevel: level,
      reorderQty: s.reorderQty ?? 0,
      suggestedQty,
      supplier: link
        ? { id: link.supplier.id, nameEn: link.supplier.nameEn, lastUnitCost: link.lastUnitCost?.toFixed(4) ?? null, currency: link.lastCurrency }
        : null,
    });
  }
  return rows.sort((a, b) => a.netPosition - b.netPosition);
}

export async function listReorderSuggestions(actor: CurrentUser) {
  if (!actor.permissions.has(PERMISSIONS.PURCHASE_VIEW)) throw errors.forbidden();
  return computeReorderSuggestions();
}

/** Creates one DRAFT purchase request from the current suggestions, for a maker to review and submit. */
export async function createRequestFromSuggestions(actor: CurrentUser, ip: string | null) {
  if (!actor.permissions.has(PERMISSIONS.PURCHASE_MANAGE)) throw errors.forbidden();
  return db.$transaction(async (tx) => {
    const rows = (await computeReorderSuggestions(tx)).filter((r) => r.suggestedQty > 0);
    if (rows.length === 0) throw errors.conflict('No SKUs currently need reordering');
    return createPurchaseRequestInTx(
      tx,
      actor,
      { note: 'Generated from reorder suggestions', lines: rows.map((r) => ({ skuCode: r.sku, qty: r.suggestedQty, note: 'Reorder suggestion' })) },
      ip,
    );
  });
}
