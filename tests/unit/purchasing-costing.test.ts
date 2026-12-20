import { describe, expect, it } from 'vitest';
import {
  acceptedQty,
  allocateExpense,
  applyMwacReceipt,
  convertToIqd,
  landedUnitCost,
  lineValueIqd,
  type AllocationLine,
} from '@/modules/purchasing/costing';

import { Prisma } from "@prisma/client";
const Dec = Prisma.Decimal;
const sumExact = (m: Map<string, Prisma.Decimal>) => {
  let total = new Dec(0);
  for (const v of m.values()) total = total.add(v);
  return total.toFixed(4);
};

describe('purchase FX conversion (historical rate)', () => {
  it('converts USD at the rate recorded on the order, rounded to 4 dp', () => {
    expect(convertToIqd('100', '1460.5').toFixed(4)).toBe('146050.0000');
    expect(convertToIqd('0.3333', '3').toFixed(4)).toBe('0.9999');
  });

  it('rejects non-positive rates and negative amounts', () => {
    expect(() => convertToIqd('10', '0')).toThrow(RangeError);
    expect(() => convertToIqd('-1', '1')).toThrow(RangeError);
  });
});

describe('line value', () => {
  it('multiplies quantity by unit cost exactly', () => {
    expect(lineValueIqd(3, '33333.3333').toFixed(4)).toBe('99999.9999');
    expect(() => lineValueIqd(-1, '1')).toThrow(RangeError);
    expect(() => lineValueIqd(1.5, '1')).toThrow(RangeError);
  });
});

describe('landed-cost allocation', () => {
  const lines: AllocationLine[] = [
    { id: 'L1', valueIqd: lineValueIqd(10, '1000'), qty: 10, weightKg: new Dec('2.5') },
    { id: 'L2', valueIqd: lineValueIqd(5, '3000'), qty: 5, weightKg: new Dec('1.0') },
    { id: 'L3', valueIqd: lineValueIqd(1, '7'), qty: 1, weightKg: new Dec('0.1') },
  ];
  const unweighted: AllocationLine[] = lines.map(({ weightKg: _w, ...rest }) => rest);

  it('defaults to item value and sums exactly to the expense total', () => {
    // Item values 10,000 / 15,000 / 7 => total 25,007. L1 = 100,000 x 10,000 / 25,007 = 39,988.80...
    const out = allocateExpense(unweighted, '100000', 'ITEM_VALUE');
    expect(out.get('L1')!.toFixed(4)).toMatch(/^39988\.80[23]\d$/);
    expect(sumExact(out)).toBe('100000.0000');
    expect(out.size).toBe(3);
  });

  it('allocates by quantity', () => {
    const out = allocateExpense(unweighted, '1600', 'QUANTITY');
    expect(out.get('L1')!.toFixed(4)).toBe('1000.0000');
    expect(out.get('L2')!.toFixed(4)).toBe('500.0000');
    expect(out.get('L3')!.toFixed(4)).toBe('100.0000');
  });

  it('allocates by weight', () => {
    // Weights 2.5 / 1.0 / 0.1 (total 3.6): 360 => 250 / 100 / 10 exactly.
    const out = allocateExpense(lines, '360', 'WEIGHT');
    expect(out.get('L1')!.toFixed(4)).toBe('250.0000');
    expect(out.get('L2')!.toFixed(4)).toBe('100.0000');
    expect(out.get('L3')!.toFixed(4)).toBe('10.0000');
  });

  it('requires weight for weight allocation', () => {
    expect(() => allocateExpense(unweighted, '100', 'WEIGHT')).toThrow(RangeError);
  });

  it('manual allocation must match the total exactly', () => {
    const out = allocateExpense(unweighted, '300', 'MANUAL', { L1: '100', L2: '150', L3: '50' });
    expect(out.get('L2')!.toFixed(4)).toBe('150.0000');
    expect(() => allocateExpense(unweighted, '300', 'MANUAL', { L1: '100', L2: '100' })).toThrow(RangeError);
    expect(() => allocateExpense(unweighted, '300', 'MANUAL')).toThrow(RangeError);
  });

  it('distributes fractional remainders so the sum is exact (no lost 0.0001)', () => {
    const thirds: AllocationLine[] = ['A', 'B', 'C'].map((id) => ({ id, valueIqd: lineValueIqd(1, '1'), qty: 1 }));
    const out = allocateExpense(thirds, '1', 'QUANTITY');
    let units = 0;
    for (const v of out.values()) units += Number(v.mul(10000).toFixed(0));
    expect(units).toBe(10000);
    expect([...out.values()].filter((v) => v.toFixed(4) === '0.3334' || v.toFixed(4) === '0.3333').length).toBe(3);
  });

  it('a zero expense allocates zero and a positive expense without lines is rejected', () => {
    expect(allocateExpense([], '0', 'ITEM_VALUE').size).toBe(0);
    expect(() => allocateExpense([], '5', 'ITEM_VALUE')).toThrow(RangeError);
  });

  it('rejects duplicate line ids', () => {
    expect(() => allocateExpense([unweighted[0], unweighted[0]], '10', 'QUANTITY')).toThrow(RangeError);
  });
});

describe('landed unit cost', () => {
  it('adds allocated expenses to line value and divides by quantity', () => {
    expect(landedUnitCost(lineValueIqd(10, '1000'), lineValueIqd(1, '1000'), 10).toFixed(4)).toBe('1100.0000');
    expect(() => landedUnitCost(lineValueIqd(0, '1'), lineValueIqd(0, '1'), 0)).toThrow(RangeError);
  });
});

describe('Moving Weighted Average Cost', () => {
  it('first receipt sets the average to the incoming landed cost', () => {
    const step = applyMwacReceipt({ qty: 0, avgCostIqd: convertToIqd('0', '1') }, 10, '1200');
    expect(step.newQty).toBe(10);
    expect(step.newAvgCostIqd.toFixed(4)).toBe('1200.0000');
  });

  it('blends existing stock with a new receipt by quantity', () => {
    // 10 units at 1000 + 30 units at 2000 => (10000 + 60000) / 40 = 1750
    const step = applyMwacReceipt({ qty: 10, avgCostIqd: convertToIqd('1000', '1') }, 30, '2000');
    expect(step.previousQty).toBe(10);
    expect(step.previousAvgCostIqd.toFixed(4)).toBe('1000.0000');
    expect(step.newQty).toBe(40);
    expect(step.newAvgCostIqd.toFixed(4)).toBe('1750.0000');
  });

  it('rounds the average to 4 dp half-up and keeps history inputs unchanged', () => {
    const prev = { qty: 2, avgCostIqd: convertToIqd('1', '1') };
    const step = applyMwacReceipt(prev, 1, '2');
    // (2*1 + 1*2) / 3 = 1.3333...
    expect(step.newAvgCostIqd.toFixed(4)).toBe('1.3333');
    expect(prev.qty).toBe(2);
    expect(prev.avgCostIqd.toFixed(4)).toBe('1.0000');
  });

  it('guards invalid inputs', () => {
    expect(() => applyMwacReceipt({ qty: -1, avgCostIqd: convertToIqd('1', '1') }, 1, '1')).toThrow(RangeError);
    expect(() => applyMwacReceipt({ qty: 1, avgCostIqd: convertToIqd('1', '1') }, 0, '1')).toThrow(RangeError);
    expect(() => applyMwacReceipt({ qty: 1, avgCostIqd: convertToIqd('1', '1') }, 1, '-5')).toThrow(RangeError);
  });
});

describe('accepted quantities', () => {
  it('only accepted units count toward inventory', () => {
    expect(acceptedQty(10, 2, 1)).toBe(7);
    expect(acceptedQty(5, 0, 0)).toBe(5);
    expect(() => acceptedQty(3, 2, 2)).toThrow(RangeError);
  });
});
