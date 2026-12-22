import { describe, expect, it } from 'vitest';
import {
  customerCreateSchema,
  customerFieldsSchema,
  dateRangeWhere,
  importRowSchema,
  listQuerySchema,
} from '@/modules/identity/customer-admin';
import { baghdadToday, presetRange } from '@/app/admin/customers/_components/model';

/**
 * CUST-GRID regression tests: business-day boundaries (Asia/Baghdad, UTC+3), create/edit validation rules and
 * the list query whitelist. Database behaviour is covered by the integration suite.
 */

const UUID = '6f1c1d2e-3a4b-4c5d-8e6f-123456789abc';
const base = {
  phone: '07700000001',
  displayName: 'Test Customer',
  status: 'REGISTERED' as const,
};

describe('Baghdad calendar dates', () => {
  // 2026-12-21 22:30 UTC is already 2026-12-22 01:30 in Baghdad.
  const now = new Date('2026-12-21T22:30:00Z');

  it('uses the Baghdad calendar day, not the UTC day', () => {
    expect(baghdadToday(now)).toBe('2026-12-22');
  });

  it('computes presets in Baghdad dates', () => {
    expect(presetRange('today', now)).toEqual({ from: '2026-12-22', to: '2026-12-22' });
    expect(presetRange('yesterday', now)).toEqual({ from: '2026-12-21', to: '2026-12-21' });
    expect(presetRange('last7', now)).toEqual({ from: '2026-12-16', to: '2026-12-22' });
    expect(presetRange('last30', now)).toEqual({ from: '2026-11-23', to: '2026-12-22' });
    expect(presetRange('thisMonth', now)).toEqual({ from: '2026-12-01', to: '2026-12-22' });
    expect(presetRange('lastMonth', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(presetRange('all', now)).toEqual({ from: '', to: '' });
  });

  it('turns a whole-day range into Baghdad boundaries (inclusive end of day)', () => {
    const where = dateRangeWhere({ dateField: 'created', from: '2026-12-22', to: '2026-12-22' }) as {
      createdAt: { gte: Date; lte: Date };
    };
    expect(where.createdAt.gte.toISOString()).toBe('2026-12-21T21:00:00.000Z');
    expect(where.createdAt.lte.toISOString()).toBe('2026-12-22T20:59:59.999Z');
  });

  it('applies explicit times in Baghdad and targets the updated field when asked', () => {
    const where = dateRangeWhere({ dateField: 'updated', from: '2026-12-22', to: '2026-12-22', fromTime: '09:30', toTime: '17:15' }) as {
      updatedAt: { gte: Date; lte: Date };
    };
    expect(where.updatedAt.gte.toISOString()).toBe('2026-12-22T06:30:00.000Z');
    expect(where.updatedAt.lte.toISOString()).toBe('2026-12-22T14:15:59.999Z');
  });

  it('leaves the query open when no dates are given', () => {
    expect(dateRangeWhere({ dateField: 'created' })).toEqual({});
  });

  it('rejects a range that ends before it starts', () => {
    expect(() => dateRangeWhere({ dateField: 'created', from: '2026-12-22', to: '2026-12-01' })).toThrow();
  });
});

describe('customer create validation', () => {
  it('accepts a registered customer with defaults', () => {
    const parsed = customerCreateSchema.safeParse(base);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.countryCode).toBe('IQ');
      expect(parsed.data.contacts).toEqual([]);
    }
  });

  it('requires a price level before a customer can be created as active', () => {
    const parsed = customerCreateSchema.safeParse({ ...base, status: 'ACTIVE' });
    expect(parsed.success).toBe(false);
    const withLevel = customerCreateSchema.safeParse({ ...base, status: 'ACTIVE', priceLevelId: UUID });
    expect(withLevel.success).toBe(true);
  });

  it('does not allow creating a suspended or rejected account directly', () => {
    expect(customerCreateSchema.safeParse({ ...base, status: 'SUSPENDED' }).success).toBe(false);
    expect(customerCreateSchema.safeParse({ ...base, status: 'REJECTED' }).success).toBe(false);
  });

  it('rejects malformed login phones', () => {
    expect(customerCreateSchema.safeParse({ ...base, phone: 'abc' }).success).toBe(false);
    expect(customerCreateSchema.safeParse({ ...base, phone: '123' }).success).toBe(false);
  });

  it('stores login phones in the same +964 format that sign-in uses', () => {
    for (const entered of ['07701234567', '+964 770 123 4567', '9647701234567']) {
      const parsed = customerCreateSchema.safeParse({ ...base, phone: entered });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.phone).toBe('+9647701234567');
    }
  });

  it('treats blank optional text and selects as empty, not invalid', () => {
    const parsed = customerCreateSchema.safeParse({ ...base, reference: '', categoryId: '', governorateId: '', companyEmail: '', priceLevelId: '' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.reference).toBeUndefined();
      expect(parsed.data.categoryId).toBeNull();
      expect(parsed.data.governorateId).toBeNull();
      expect(parsed.data.priceLevelId).toBeNull();
    }
  });

  it('requires latitude and longitude together and within range', () => {
    expect(customerFieldsSchema.safeParse({ displayName: 'Test Customer', latitude: '33.3', longitude: '' }).success).toBe(false);
    expect(customerFieldsSchema.safeParse({ displayName: 'Test Customer', latitude: '91', longitude: '44' }).success).toBe(false);
    expect(customerFieldsSchema.safeParse({ displayName: 'Test Customer', latitude: '33.3333', longitude: '44.4444' }).success).toBe(true);
  });

  it('allows at most one primary contact and requires contact names', () => {
    const two = customerFieldsSchema.safeParse({
      displayName: 'Test Customer',
      contacts: [
        { name: 'A', isPrimary: true },
        { name: 'B', isPrimary: true },
      ],
    });
    expect(two.success).toBe(false);
    expect(customerFieldsSchema.safeParse({ displayName: 'Test Customer', contacts: [{ name: '', phone: '07700000002' }] }).success).toBe(false);
  });
});

describe('customer list query', () => {
  it('uses safe defaults', () => {
    const parsed = listQuerySchema.parse({});
    expect(parsed).toMatchObject({ view: 'active', dateField: 'created', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25 });
  });

  it('rejects unknown status and sort values', () => {
    expect(listQuerySchema.safeParse({ status: 'OWNER' }).success).toBe(false);
    expect(listQuerySchema.safeParse({ sort: 'password' }).success).toBe(false);
    expect(listQuerySchema.safeParse({ view: 'everything' }).success).toBe(false);
  });

  it('rejects malformed dates and times', () => {
    expect(listQuerySchema.safeParse({ from: '22/12/2026' }).success).toBe(false);
    expect(listQuerySchema.safeParse({ fromTime: '9:30' }).success).toBe(false);
  });
});

describe('customer CSV row validation', () => {
  it('accepts a minimal row and rejects a row without a usable phone', () => {
    expect(importRowSchema.safeParse({ phone: '07700000003', name: 'Imported Customer' }).success).toBe(true);
    expect(importRowSchema.safeParse({ phone: '', name: 'Imported Customer' }).success).toBe(false);
    expect(importRowSchema.safeParse({ phone: '07700000003', name: 'X' }).success).toBe(false);
  });
});
