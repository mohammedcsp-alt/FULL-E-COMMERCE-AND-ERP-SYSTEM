import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { actorFor, STAFF } from '../helpers/fixtures';
import { getShippingBalances } from '@/modules/accounting/shipping-balances';
import { getCustomerStatement, statementRangeFromParams, statementToCsv } from '@/modules/sales/customer-statement';
import { recordPayment } from '@/modules/sales/payments';
import { handedOverOrder } from './sales-v34-financial-helpers';

const DAY = 24 * 3600 * 1000;

describe('V3.4 customer statement periods, export and access (ISSUE B)', () => {
  it('opening balance is everything before "from"; only rows inside the window are listed; closing = opening + period', async () => {
    const f = await handedOverOrder(2);
    await recordPayment(f.manager, { orderId: f.orderId, method: 'CASH', amount: '500', allocations: [] });
    const all = await getCustomerStatement(f.manager, f.customerId);
    expect(all.allTimeBalance).toBe(String(Number(f.total) - 500));

    const future = await getCustomerStatement(f.manager, f.customerId, { from: new Date(Date.now() + 2 * DAY) });
    expect(future.openingBalance).toBe(all.allTimeBalance);
    expect(future.rows).toHaveLength(0);
    expect(future.closingBalance).toBe(all.allTimeBalance);

    const win = await getCustomerStatement(f.manager, f.customerId, { from: new Date(Date.now() - 2 * DAY), to: new Date(Date.now() + DAY) });
    expect(win.rows.length).toBeGreaterThan(0);
    const movement = BigInt(win.periodTotals.debit) - BigInt(win.periodTotals.credit);
    expect(BigInt(win.openingBalance) + movement).toBe(BigInt(win.closingBalance));
    expect(win.closingBalance).toBe(all.allTimeBalance);
    expect(win.reconciles).toBe(true);
  });

  it('running balance on each balance row equals the previous balance plus its debit minus credit', async () => {
    const f = await handedOverOrder(2);
    await recordPayment(f.manager, { orderId: f.orderId, method: 'BANK_TRANSFER', bankReference: 'TRX-RUN-001', amount: '700', allocations: [] });
    const st = await getCustomerStatement(f.manager, f.customerId);
    let running = BigInt(st.openingBalance);
    for (const r of st.rows.filter((x) => x.affectsBalance)) {
      running += BigInt(r.debit ?? '0') - BigInt(r.credit ?? '0');
      expect(r.balance).toBe(running.toString());
    }
    expect(running.toString()).toBe(st.closingBalance);
  });

  it('CSV export is UTF-8 with a byte order mark and carries the balance columns', async () => {
    const f = await handedOverOrder(2);
    const st = await getCustomerStatement(f.manager, f.customerId);
    const buf = statementToCsv(st);
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.subarray(3).toString('utf8');
    expect(text).toContain('Running balance (IQD)');
    expect(text).toContain(f.invoice.invoiceNumber);
    expect(text).toContain(`Authoritative balance`);
  });

  it('date parameters: Baghdad days, rejects invalid dates and an inverted range', () => {
    const r = statementRangeFromParams(new URLSearchParams('from=2026-01-01&to=2026-01-31'));
    expect(r.from?.toISOString()).toBe('2025-12-31T21:00:00.000Z');
    expect(r.to?.toISOString()).toBe('2026-01-31T20:59:59.999Z');
    expect(() => statementRangeFromParams(new URLSearchParams('from=not-a-date'))).toThrow();
    expect(() => statementRangeFromParams(new URLSearchParams('from=2026-02-10&to=2026-02-01'))).toThrow();
    expect(statementRangeFromParams(new URLSearchParams(''))).toEqual({ from: undefined, to: undefined });
  });

  it('a user without payment.view or finance.view cannot read customer money; an unknown customer is not found', async () => {
    const f = await handedOverOrder(2);
    const picker = await actorFor(STAFF.picker);
    await expect(getCustomerStatement(picker, f.customerId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getShippingBalances(picker)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getCustomerStatement(f.manager, randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
