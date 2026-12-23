import 'server-only';
import { Prisma } from '@prisma/client';
import { errors } from '@/lib/errors';
import { DISCOUNT_LIMIT_PERCENT } from './discounts';

/**
 * Discount arithmetic for sales orders (line and order level). Pure functions: no database access.
 * Amounts are whole IQD (Decimal 18,0, rounded half-up). A percentage is an integer 0..100. A fixed amount is an
 * integer IQD amount not above the base it applies to. The effective percentage of a fixed amount is used for the
 * approval limit, rounded up so a discount can never sneak under the limit.
 */

export type DiscountKind = 'PERCENT' | 'AMOUNT';
export type DiscountInput = { kind: DiscountKind | null; value: number };

const D = Prisma.Decimal;

export function parseDiscount(input: DiscountInput | null | undefined, label: string): DiscountInput {
  if (!input || !input.kind || !input.value) return { kind: null, value: 0 };
  if (input.kind !== 'PERCENT' && input.kind !== 'AMOUNT') throw errors.validation(`${label}: discount type must be a percentage or a fixed amount`);
  if (!Number.isInteger(input.value) || input.value < 0) throw errors.validation(`${label}: discount must be a whole, non-negative number`);
  if (input.kind === 'PERCENT' && input.value > 100) throw errors.validation(`${label}: a percentage discount cannot exceed 100`);
  return { kind: input.kind, value: input.value };
}

/** Amount and effective percentage of a discount applied to a base (IQD). */
export function applyDiscount(base: Prisma.Decimal, d: DiscountInput, label: string): { amount: Prisma.Decimal; effectivePct: number } {
  if (!d.kind || d.value === 0 || base.lte(0)) return { amount: new D(0), effectivePct: 0 };
  if (d.kind === 'PERCENT') {
    return { amount: base.mul(d.value).div(100).toDecimalPlaces(0, D.ROUND_HALF_UP), effectivePct: d.value };
  }
  const amount = new D(d.value);
  if (amount.gt(base)) throw errors.validation(`${label}: a fixed discount cannot exceed the amount it applies to`);
  return { amount, effectivePct: Math.ceil(amount.mul(100).div(base).toNumber()) };
}

export function needsApproval(effectivePct: number): boolean {
  return effectivePct > DISCOUNT_LIMIT_PERCENT;
}

export const DISCOUNT_RULES = {
  limitPercent: DISCOUNT_LIMIT_PERCENT,
  note: 'Discounts above the limit need an approved DISCOUNT_OVERRIDE for the order (maker-checker). Below-cost pricing cannot be checked: no cost price is recorded in the data model.',
} as const;

/**
 * Spreads an order-level discount across lines in proportion to each line's net total (whole IQD, half-up).
 * The last line takes the rounding remainder so the allocations always sum to the order discount exactly.
 */
export function allocateOrderDiscount(items: Array<{ id: string; lineTotal: Prisma.Decimal }>, amount: Prisma.Decimal): Map<string, Prisma.Decimal> {
  const out = new Map<string, Prisma.Decimal>();
  const total = items.reduce((acc, i) => acc.add(i.lineTotal), new Prisma.Decimal(0));
  if (amount.lte(0) || total.lte(0)) {
    for (const i of items) out.set(i.id, new Prisma.Decimal(0));
    return out;
  }
  let allocated = new Prisma.Decimal(0);
  items.forEach((item, index) => {
    const share =
      index === items.length - 1
        ? amount.sub(allocated)
        : amount.mul(item.lineTotal).div(total).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
    allocated = allocated.add(share);
    out.set(item.id, share);
  });
  return out;
}

/** Net amount for the accepted quantity of a line: the order-line net prorated by accepted / ordered qty (whole IQD). */
export function prorateAccepted(netLineTotal: Prisma.Decimal, acceptedQty: number, orderedQty: number): Prisma.Decimal {
  if (acceptedQty <= 0 || orderedQty <= 0) return new Prisma.Decimal(0);
  if (acceptedQty >= orderedQty) return netLineTotal;
  return netLineTotal.mul(acceptedQty).div(orderedQty).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
}
