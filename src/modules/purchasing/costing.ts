import { Prisma } from '@prisma/client';

/**
 * V3.5 purchase costing core. Pure functions only (no database access), so the financial rules
 * are testable in isolation and reused by the receipt posting service.
 *
 * Policy (approved decisions 2, 4, 5, 16, 17):
 * - Costs are IQD with 4 decimal places internally; the 4th place is never shown to users.
 * - Foreign amounts convert to IQD at the rate recorded on the purchase order (historical rate).
 * - Landed expenses are allocated across lines by item value (default), quantity, weight, or manual split.
 * - Moving Weighted Average Cost (MWAC) is recomputed only from accepted quantities at receipt time.
 * - Allocation always sums exactly to the expense total (no lost or invented fractions).
 */

// Higher precision than the global Prisma.Decimal default (20 significant digits), so that
// avgCost * qty and similar intermediate products cannot silently round.
const Dec = Prisma.Decimal.clone({ precision: 60, rounding: Prisma.Decimal.ROUND_HALF_UP });
export type Dec = Prisma.Decimal;

export const COST_DP = 4;
const UNIT = new Dec('0.0001');

export type AllocationMethod = 'ITEM_VALUE' | 'QUANTITY' | 'WEIGHT' | 'MANUAL';

export interface AllocationLine {
  id: string;
  /** Line value in IQD (qty x unit cost x FX), before landed expenses. */
  valueIqd: Dec;
  qty: number;
  weightKg?: Dec | null;
}

function toDec(v: Dec | string | number): Dec {
  const d = new Dec(v);
  if (!d.isFinite()) throw new RangeError('Amount must be finite');
  return d;
}

function round4(v: Dec): Dec {
  return v.toDecimalPlaces(COST_DP, Dec.ROUND_HALF_UP);
}

function assertNonNegativeInt(n: number, label: string): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${label} must be a non-negative integer`);
}

/** Converts a foreign-currency amount to IQD at a recorded historical rate. */
export function convertToIqd(amountForeign: Dec | string | number, rateToIqd: Dec | string | number): Dec {
  const amount = toDec(amountForeign);
  const rate = toDec(rateToIqd);
  if (amount.isNegative()) throw new RangeError('Amount cannot be negative');
  if (rate.lte(0)) throw new RangeError('Exchange rate must be positive');
  return round4(amount.mul(rate));
}

/** Line value (qty x unit cost in IQD). */
export function lineValueIqd(qty: number, unitCostIqd: Dec | string | number): Dec {
  assertNonNegativeInt(qty, 'Quantity');
  const unit = toDec(unitCostIqd);
  if (unit.isNegative()) throw new RangeError('Unit cost cannot be negative');
  return round4(unit.mul(qty));
}

/**
 * Allocates a landed-cost expense across lines. Returns the allocated IQD per line id.
 * Sum of allocations equals totalIqd exactly. Remainders (in 0.0001 units) go to the lines with the largest
 * fractional share; ties break by line id, so the result is deterministic.
 */
export function allocateExpense(
  lines: AllocationLine[],
  totalIqd: Dec | string | number,
  method: AllocationMethod,
  manual?: Record<string, Dec | string | number>,
): Map<string, Dec> {
  const total = round4(toDec(totalIqd));
  if (total.isNegative()) throw new RangeError('Expense total cannot be negative');
  const result = new Map<string, Dec>();
  if (lines.length === 0) {
    if (total.isZero()) return result;
    throw new RangeError('Cannot allocate an expense without lines');
  }
  const ids = new Set(lines.map((l) => l.id));
  if (ids.size !== lines.length) throw new RangeError('Duplicate line id in allocation');

  if (method === 'MANUAL') {
    if (!manual) throw new RangeError('Manual allocation requires amounts per line');
    let sum = new Dec(0);
    for (const line of lines) {
      const amount = round4(toDec(manual[line.id] ?? 0));
      if (amount.isNegative()) throw new RangeError('Manual allocation cannot be negative');
      result.set(line.id, amount);
      sum = sum.add(amount);
    }
    if (!sum.eq(total)) throw new RangeError('Manual allocation must sum exactly to the expense total');
    return result;
  }

  const bases = lines.map((line) => {
    if (method === 'ITEM_VALUE') return round4(toDec(line.valueIqd));
    if (method === 'QUANTITY') return new Dec(line.qty);
    if (line.weightKg === undefined || line.weightKg === null) {
      throw new RangeError('Weight allocation requires a weight for every line');
    }
    return toDec(line.weightKg);
  });
  const baseSum = bases.reduce((a, b) => a.add(b), new Dec(0));
  if (baseSum.lte(0)) {
    if (total.isZero()) {
      for (const l of lines) result.set(l.id, new Dec(0));
      return result;
    }
    throw new RangeError('Allocation base is zero; cannot allocate a positive expense');
  }

  // Largest-remainder method on 0.0001 units.
  const totalUnits = total.div(UNIT).toDecimalPlaces(0, Dec.ROUND_DOWN);
  const rows = lines.map((line, i) => {
    const exact = totalUnits.mul(bases[i]).div(baseSum);
    const floorUnits = exact.toDecimalPlaces(0, Dec.ROUND_DOWN);
    return { id: line.id, floorUnits, frac: exact.sub(floorUnits) };
  });
  const remaining = totalUnits.sub(rows.reduce((a, r) => a.add(r.floorUnits), new Dec(0))).toNumber();
  const order = [...rows].sort((a, b) => (b.frac.cmp(a.frac) !== 0 ? b.frac.cmp(a.frac) : a.id.localeCompare(b.id)));
  const bump = new Set<string>();
  for (let i = 0; i < remaining; i++) bump.add(order[i % order.length].id);
  for (const r of rows) {
    const units = r.floorUnits.add(bump.has(r.id) ? 1 : 0);
    result.set(r.id, units.mul(UNIT));
  }
  return result;
}

/** Landed unit cost: (line value + allocated expenses) / qty, rounded to 4 dp. */
export function landedUnitCost(valueIqd: Dec, allocatedIqd: Dec, qty: number): Dec {
  if (!Number.isSafeInteger(qty) || qty <= 0) throw new RangeError('Landed unit cost requires a positive quantity');
  return round4(toDec(valueIqd).add(toDec(allocatedIqd)).div(qty));
}

export interface CostState {
  /** On-hand quantity used for costing (accepted stock, never negative). */
  qty: number;
  avgCostIqd: Dec;
}

export interface MwacStep {
  previousQty: number;
  previousAvgCostIqd: Dec;
  qtyAccepted: number;
  unitLandedCostIqd: Dec;
  newQty: number;
  newAvgCostIqd: Dec;
}

/**
 * Moving Weighted Average Cost after accepting `qtyAccepted` units at `unitLandedCostIqd`.
 * - Only accepted quantities are costed in; rejected and damaged goods do not change the average.
 * - When stock is zero, the average becomes the incoming landed cost (no carry-over from history).
 * - Returns the previous and new state so the caller can persist an append-only history row.
 */
export function applyMwacReceipt(state: CostState, qtyAccepted: number, unitLandedCostIqd: Dec | string | number): MwacStep {
  assertNonNegativeInt(state.qty, 'On-hand quantity');
  if (!Number.isSafeInteger(qtyAccepted) || qtyAccepted <= 0) throw new RangeError('Accepted quantity must be positive');
  const unit = round4(toDec(unitLandedCostIqd));
  if (unit.isNegative()) throw new RangeError('Unit landed cost cannot be negative');
  const prevAvg = round4(toDec(state.avgCostIqd));
  if (prevAvg.isNegative()) throw new RangeError('Average cost cannot be negative');

  const newQty = state.qty + qtyAccepted;
  const newAvg =
    state.qty === 0
      ? unit
      : round4(prevAvg.mul(state.qty).add(unit.mul(qtyAccepted)).div(newQty));
  return {
    previousQty: state.qty,
    previousAvgCostIqd: prevAvg,
    qtyAccepted,
    unitLandedCostIqd: unit,
    newQty,
    newAvgCostIqd: newAvg,
  };
}

/** Accepted quantity = received minus rejected minus damaged. Throws if the split does not balance. */
export function acceptedQty(received: number, rejected: number, damaged: number): number {
  assertNonNegativeInt(received, 'Received');
  assertNonNegativeInt(rejected, 'Rejected');
  assertNonNegativeInt(damaged, 'Damaged');
  if (rejected + damaged > received) throw new RangeError('Rejected and damaged cannot exceed received');
  return received - rejected - damaged;
}
