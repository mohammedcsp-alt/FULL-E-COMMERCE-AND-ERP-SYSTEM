/** Shared client-side types and date helpers for the customers grid. */

export type Option = { id: string; name: string };
export type GridPerms = { create: boolean; edit: boolean; archive: boolean; approve: boolean };

export type CustomerStatus = 'REGISTERED' | 'APPROVAL_PENDING' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED';

export type CustomerRow = {
  id: string;
  customerCode: number | null;
  phone: string;
  displayName: string | null;
  status: CustomerStatus;
  priceLevel: { id: string; code: string; name: string } | null;
  category: { id: string; name: string } | null;
  countryCode: string;
  governorate: { id: string; name: string } | null;
  reference: string | null;
  companyPhone1: string | null;
  companyPhone2: string | null;
  companyEmail: string | null;
  contactsCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type Preset = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'all';

const BAGHDAD_MS = 3 * 60 * 60 * 1000;

/** Today's calendar date in Asia/Baghdad (UTC+3, no DST), formatted YYYY-MM-DD. */
export function baghdadToday(now: Date = new Date()): string {
  return new Date(now.getTime() + BAGHDAD_MS).toISOString().slice(0, 10);
}

function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Inclusive from/to dates (YYYY-MM-DD, Baghdad) for a preset. "all" clears the range. */
export function presetRange(preset: Preset, now: Date = new Date()): { from: string; to: string } {
  const t = baghdadToday(now);
  switch (preset) {
    case 'today':
      return { from: t, to: t };
    case 'yesterday': {
      const y = shiftDays(t, -1);
      return { from: y, to: y };
    }
    case 'last7':
      return { from: shiftDays(t, -6), to: t };
    case 'last30':
      return { from: shiftDays(t, -29), to: t };
    case 'thisMonth':
      return { from: `${t.slice(0, 8)}01`, to: t };
    case 'lastMonth': {
      const y = Number(t.slice(0, 4));
      const m = Number(t.slice(5, 7));
      const first = new Date(Date.UTC(y, m - 2, 1));
      const last = new Date(Date.UTC(y, m - 1, 0));
      return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
    }
    default:
      return { from: '', to: '' };
  }
}

/** Formats an ISO timestamp for the grid in Baghdad time. */
export function formatBaghdad(iso: string, locale: 'ar' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-IQ' : 'en-GB', {
    timeZone: 'Asia/Baghdad',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}
