import 'server-only';
import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import type { CurrentUser } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getNumberSetting } from '@/lib/settings';
import { missingColumns, parseTable, SALES_ORDER_LINE_COLUMNS } from '@/modules/imports/table';
import { applyDiscount, DISCOUNT_RULES, needsApproval, type DiscountInput } from '@/modules/sales/order-pricing';
import { customerForOrder } from '@/modules/sales/sales-orders';

/**
 * Sales-order line import. Read-only: it parses and validates a CSV or XLSX file and returns a preview.
 * Nothing is written here. Confirmed rows are added to the draft form, and the existing draft save
 * re-validates every line (prices, discount limits, stock) before anything is stored.
 *
 * Rules: SKU is the primary identifier; an exact, unique product name is the fallback. Products are never created
 * and master prices are never changed. A unit price below the customer's tier becomes a line discount (so the
 * normal discount limit and approval rules apply); a price above the tier is refused.
 */

export type ImportStatus = 'OK' | 'STOCK_SHORT' | 'INVALID' | 'UNMATCHED' | 'AMBIGUOUS' | 'DUPLICATE' | 'OVER_LIMIT';
export const BLOCKING: ReadonlySet<ImportStatus> = new Set(['INVALID', 'UNMATCHED', 'AMBIGUOUS', 'DUPLICATE', 'OVER_LIMIT']);

export type ImportProduct = { skuId: string; sku: string; nameEn: string; nameAr: string; unitPrice: string; available: number };
export type ImportRow = {
  rowNumber: number;
  status: ImportStatus;
  message: string;
  requested: { sku: string; name: string; qty: string; unitPrice: string; discount: string; note: string };
  product: ImportProduct | null;
  candidates: ImportProduct[];
  qty: number | null;
  /** Discount that will be applied to the line (from the Discount column, or derived from a lower unit price). */
  discount: DiscountInput | null;
  lineTotal: string | null;
  /** Unit price typed in the file (if any), and the per-unit discount it implies. The client rescales when qty changes. */
  overridePrice: string | null;
  unitDiscount: number | null;
};

const HEADER_HELP = 'The file needs a QTY column and a SKU or PRODUCT_NAME column.';

/** "10%" → percent; "500" → fixed amount. Blank means no discount. */
function parseDiscountCell(raw: string, label: string): DiscountInput | null {
  const t = raw.trim();
  if (!t) return null;
  if (t.endsWith('%')) {
    const n = Number(t.slice(0, -1).trim());
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error(`${label}: percentage must be a whole number from 1 to 100`);
    return { kind: 'PERCENT', value: n };
  }
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${label}: discount must be a whole amount above 0, or a percentage like 10%`);
  return { kind: 'AMOUNT', value: n };
}

function parseQty(raw: string, max: number): number {
  if (!/^\d+$/.test(raw.trim())) throw new Error('Quantity must be a whole number');
  const n = Number(raw.trim());
  if (n < 1 || n > max) throw new Error(`Quantity must be from 1 to ${max}`);
  return n;
}

function parsePrice(raw: string): Prisma.Decimal | null {
  const t = raw.trim().replace(/,/g, '');
  if (!t) return null;
  if (!/^\d+$/.test(t)) throw new Error('Unit price must be a whole IQD amount');
  return new Prisma.Decimal(t);
}

function toProduct(s: { id: string; sku: string; nameEn: string; nameAr: string; tierPrices: Array<{ amount: Prisma.Decimal }>; inventory: { physicalOnHand: number; reservedQty: number } | null }): ImportProduct {
  return {
    skuId: s.id,
    sku: s.sku,
    nameEn: s.nameEn,
    nameAr: s.nameAr,
    unitPrice: s.tierPrices[0] ? s.tierPrices[0].amount.toFixed(0) : '',
    available: s.inventory ? Math.max(0, s.inventory.physicalOnHand - s.inventory.reservedQty) : 0,
  };
}

const PRODUCT_INCLUDE = { tierPrices: true, inventory: { select: { physicalOnHand: true, reservedQty: true } } } as const;

/** Looks up a product by SKU (exact first, then case-insensitive). Products must be published, active, and not deleted. */
async function matchBySku(tx: Tx, levelId: string, sku: string) {
  const exact = await tx.sku.findUnique({ where: { sku }, include: { ...PRODUCT_INCLUDE, tierPrices: { where: { priceLevelId: levelId } } } });
  const hit = exact ?? (await tx.sku.findFirst({ where: { sku: { equals: sku, mode: 'insensitive' } }, include: { ...PRODUCT_INCLUDE, tierPrices: { where: { priceLevelId: levelId } } } }));
  return hit && hit.published && hit.active && !hit.deletedAt ? [hit] : [];
}

/** Exact, case-insensitive name match. Returns every candidate so ambiguity is visible to the user. */
async function matchByName(tx: Tx, levelId: string, name: string) {
  const term = name.trim();
  return tx.sku.findMany({
    where: {
      published: true,
      active: true,
      deletedAt: null,
      OR: [{ nameEn: { equals: term, mode: 'insensitive' } }, { nameAr: { equals: term, mode: 'insensitive' } }],
    },
    include: { ...PRODUCT_INCLUDE, tierPrices: { where: { priceLevelId: levelId } } },
    take: 10,
  });
}

export async function previewSalesOrderImport(
  actor: CurrentUser,
  input: { customerId: string; buffer: Buffer; filename: string; existingSkuIds: string[] },
) {
  if (!actor.permissions.has(PERMISSIONS.ORDER_EDIT_ADMIN)) throw errors.forbidden();
  const table = await parseTable(input.buffer, input.filename);
  const missing = missingColumns(table.headers, SALES_ORDER_LINE_COLUMNS);
  if (missing.length || !(table.headers.includes('SKU') || table.headers.includes('PRODUCT_NAME'))) {
    throw errors.validation(`Missing required column(s): ${[...missing, ...(table.headers.includes('SKU') || table.headers.includes('PRODUCT_NAME') ? [] : ['SKU or PRODUCT_NAME'])].join(', ')}. ${HEADER_HELP}`);
  }
  if (table.rows.length === 0) throw errors.validation('The file has no data rows');

  return db.$transaction(async (tx) => {
    const { level } = await customerForOrder(tx, input.customerId);
    const maxQty = await getNumberSetting(tx, 'order.maxQtyPerSku', 100);
    const seen = new Set<string>(input.existingSkuIds);
    const rows: ImportRow[] = [];

    for (const r of table.rows) {
      const v = r.values;
      const requested = {
        sku: v.SKU ?? '',
        name: v.PRODUCT_NAME ?? '',
        qty: v.QTY ?? '',
        unitPrice: v.UNIT_PRICE ?? '',
        discount: v.DISCOUNT ?? '',
        note: v.NOTE ?? '',
      };
      const base = { rowNumber: r.rowNumber, requested, product: null as ImportProduct | null, candidates: [] as ImportProduct[], qty: null as number | null, discount: null as DiscountInput | null, lineTotal: null as string | null, overridePrice: null as string | null, unitDiscount: null as number | null };
      if (!requested.sku && !requested.name && !requested.qty) continue; // blank row

      if (!requested.sku && !requested.name) {
        rows.push({ ...base, status: 'INVALID', message: 'Provide a SKU or a product name' });
        continue;
      }

      let qty: number;
      try {
        qty = parseQty(requested.qty, maxQty);
      } catch (e) {
        rows.push({ ...base, status: 'INVALID', message: (e as Error).message });
        continue;
      }

      // Product match: SKU first; exact unique name only when no SKU is given.
      let matches: Array<Awaited<ReturnType<typeof matchBySku>>[number]> = [];
      if (requested.sku) {
        matches = await matchBySku(tx, level.id, requested.sku);
        if (matches.length === 0) {
          rows.push({ ...base, qty, status: 'UNMATCHED', message: `SKU "${requested.sku}" was not found or is not for sale. Choose the product manually.` });
          continue;
        }
      } else {
        const named = await matchByName(tx, level.id, requested.name);
        if (named.length === 0) {
          rows.push({ ...base, qty, status: 'UNMATCHED', message: `No product named "${requested.name}". Choose the product manually.` });
          continue;
        }
        if (named.length > 1) {
          rows.push({ ...base, qty, status: 'AMBIGUOUS', candidates: named.map(toProduct), message: `${named.length} products match this name. Choose one.` });
          continue;
        }
        matches = named;
      }
      const sku = matches[0];
      const product = toProduct(sku);
      const tier = sku.tierPrices[0]?.amount;
      if (!tier) {
        rows.push({ ...base, qty, product, status: 'INVALID', message: `No price for ${sku.sku} at this customer's price level` });
        continue;
      }

      let discount: DiscountInput | null;
      try {
        discount = parseDiscountCell(requested.discount, 'Discount');
        const price = parsePrice(requested.unitPrice);
        if (price !== null) {
          if (discount) throw new Error('Use either Unit price or Discount for a line, not both');
          if (price.gt(tier)) throw new Error(`Unit price ${price.toFixed(0)} is above the customer's price ${tier.toFixed(0)}. Prices cannot be raised on an order.`);
          if (price.lt(tier)) discount = { kind: 'AMOUNT', value: tier.sub(price).mul(qty).toNumber() };
          base.overridePrice = price.toFixed(0);
          base.unitDiscount = tier.sub(price).toNumber();
        }
      } catch (e) {
        rows.push({ ...base, qty, product, status: 'INVALID', message: (e as Error).message });
        continue;
      }

      const base_ = tier.mul(qty);
      const applied = applyDiscount(base_, discount ?? { kind: null, value: 0 }, 'Line');
      const pct = applied.effectivePct;
      const lineTotal = base_.sub(applied.amount).toFixed(0);

      if (seen.has(sku.id)) {
        rows.push({ ...base, qty, product, discount, lineTotal, status: 'DUPLICATE', message: `${sku.sku} is already in this order or earlier in the file. Remove one of them.` });
        continue;
      }
      if (needsApproval(pct)) {
        rows.push({ ...base, qty, product, discount, lineTotal, status: 'OVER_LIMIT', message: `Discount ${pct}% is above the ${DISCOUNT_RULES.limitPercent}% limit. Reduce it; larger discounts need a manager override after the draft is saved.` });
        continue;
      }
      seen.add(sku.id);
      if (qty > product.available) {
        rows.push({ ...base, qty, product, discount, lineTotal, status: 'STOCK_SHORT', message: `Only ${product.available} available. The order can be saved, but it cannot be issued until stock is available.` });
        continue;
      }
      rows.push({ ...base, qty, product, discount, lineTotal, status: 'OK', message: '' });
    }

    const counts = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
    return { format: table.format, rows, counts, rowCount: rows.length };
  });
}

/** Template workbook with the documented columns and one example row (XLSX). */
export async function salesOrderImportTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Order lines');
  sheet.columns = [
    { header: 'SKU', key: 'SKU', width: 22 },
    { header: 'PRODUCT_NAME', key: 'PRODUCT_NAME', width: 36 },
    { header: 'QTY', key: 'QTY', width: 10 },
    { header: 'UNIT_PRICE', key: 'UNIT_PRICE', width: 14 },
    { header: 'DISCOUNT', key: 'DISCOUNT', width: 12 },
    { header: 'NOTE', key: 'NOTE', width: 30 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.addRow({ SKU: 'EXAMPLE-SKU', PRODUCT_NAME: '(optional if SKU is given)', QTY: 2, UNIT_PRICE: '', DISCOUNT: '5%', NOTE: 'Optional note' });
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
