'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client-api';

type Status = 'DRAFT' | 'SUBMITTED' | 'ON_HOLD_LOCAL' | 'CANCELLATION_REQUESTED' | 'CANCELLED';
type Row = {
  id: string;
  orderNumber: string;
  quotationNumber: string | null;
  customerName: string | null;
  customerPhone: string;
  currency: string;
  issueDate: string | null;
  deliveryDate: string | null;
  status: Status;
  salesChannel: string;
  lineCount: number;
  unitCount: number;
  deliveryNotice: { number: string; status: string } | null;
  invoiceCount: number;
  fulfillmentStatus: string | null;
  awaitingSupply: boolean;
  totalCod: string;
  submittedAt: string;
  updatedAt: string;
  archivedAt: string | null;
};
type ListResult = { total: number; items: Row[]; counters: { drafts: number; issued: number; onHold: number; cancellationRequested: number; cancelled: number } };
type Filters = { status: string; customerId: string; channel: string; deliveryNotice: 'any' | 'with' | 'without'; dateField: 'issue' | 'created' | 'updated'; from: string; to: string };
type SortKey = 'orderNumber' | 'issueDate' | 'totalCod' | 'status' | 'createdAt' | 'updatedAt';
type ColumnKey = 'number' | 'quotation' | 'customer' | 'lines' | 'currency' | 'issue' | 'delivery' | 'status' | 'channel' | 'notice' | 'invoices' | 'total' | 'created' | 'updated';

const COLUMNS: Array<{ key: ColumnKey; sort?: SortKey; defaultOn: boolean }> = [
  { key: 'number', sort: 'orderNumber', defaultOn: true },
  { key: 'quotation', defaultOn: false },
  { key: 'customer', defaultOn: true },
  { key: 'lines', defaultOn: true },
  { key: 'currency', defaultOn: true },
  { key: 'issue', sort: 'issueDate', defaultOn: true },
  { key: 'delivery', defaultOn: false },
  { key: 'status', sort: 'status', defaultOn: true },
  { key: 'channel', defaultOn: true },
  { key: 'notice', defaultOn: true },
  { key: 'invoices', defaultOn: true },
  { key: 'total', sort: 'totalCod', defaultOn: true },
  { key: 'created', sort: 'createdAt', defaultOn: false },
  { key: 'updated', sort: 'updatedAt', defaultOn: false },
];
const STORAGE_KEY = 'supplynest.salesOrders.columns.v1';
const PAGE_SIZE = 25;
const EMPTY: Filters = { status: '', customerId: '', channel: '', deliveryNotice: 'any', dateField: 'created', from: '', to: '' };

function defaultVisible(): Record<ColumnKey, boolean> {
  return Object.fromEntries(COLUMNS.map((c) => [c.key, c.defaultOn])) as Record<ColumnKey, boolean>;
}
function baghdadDay(offsetDays = 0): string {
  return new Date(Date.now() + 3 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);
}
function presetRange(p: 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'lastMonth' | 'all'): { from: string; to: string } {
  const now = new Date(Date.now() + 3 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  switch (p) {
    case 'today': return { from: baghdadDay(), to: baghdadDay() };
    case 'yesterday': return { from: baghdadDay(-1), to: baghdadDay(-1) };
    case '7d': return { from: baghdadDay(-6), to: baghdadDay() };
    case '30d': return { from: baghdadDay(-29), to: baghdadDay() };
    case 'month': return { from: `${y}-${String(m + 1).padStart(2, '0')}-01`, to: baghdadDay() };
    case 'lastMonth': {
      const first = new Date(Date.UTC(y, m - 1, 1));
      const last = new Date(Date.UTC(y, m, 0));
      return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
    }
    default: return { from: '', to: '' };
  }
}

export function SalesOrdersGrid({ locale, canManage, customers, channels }: {
  locale: 'ar' | 'en';
  canManage: boolean;
  customers: Array<{ id: string; label: string }>;
  channels: Array<{ code: string; ar: string; en: string }>;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [view, setView] = useState<'active' | 'archived'>('active');
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [visible, setVisible] = useState<Record<ColumnKey, boolean>>(defaultVisible);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'createdAt', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [counters, setCounters] = useState<ListResult['counters'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) setVisible({ ...defaultVisible(), ...(JSON.parse(raw) as Partial<Record<ColumnKey, boolean>>) });
    } catch {
      /* ignore corrupt preferences */
    }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(visible));
    } catch {
      /* storage unavailable */
    }
  }, [visible]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      const sp = new URLSearchParams({ view, sort: sort.key, dir: sort.dir, page: String(page), pageSize: String(PAGE_SIZE), dateField: applied.dateField, deliveryNotice: applied.deliveryNotice });
      if (q) sp.set('q', q);
      if (applied.status) sp.set('status', applied.status);
      if (applied.customerId) sp.set('customerId', applied.customerId);
      if (applied.channel) sp.set('channel', applied.channel);
      if (applied.from) sp.set('from', applied.from);
      if (applied.to) sp.set('to', applied.to);
      const res = await api<ListResult>(`/api/v1/sales/orders?${sp.toString()}`);
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setRows(res.data.items);
      setTotal(res.data.total);
      setCounters(res.data.counters);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [view, applied, q, sort, page, reloadKey]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const visibleCols = COLUMNS.filter((c) => visible[c.key]);
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const labels: Record<ColumnKey, string> = {
    number: L('الرقم', 'No.'),
    quotation: L('رقم عرض السعر', 'Quotation no.'),
    customer: L('العميل', 'Customer'),
    lines: L('المنتجات', 'Products'),
    currency: L('العملة', 'Currency'),
    issue: L('الإصدار', 'Issued'),
    delivery: L('التسليم', 'Delivery'),
    status: L('الحالة', 'Status'),
    channel: L('قناة البيع', 'Channel'),
    notice: L('إشعار التسليم', 'Delivery notice'),
    invoices: L('الفواتير', 'Invoices'),
    total: L('الإجمالي', 'Total'),
    created: L('تاريخ الإنشاء', 'Created'),
    updated: L('تاريخ التحديث', 'Updated'),
  };
  const statusLabel = (s: Status) =>
    ({ DRAFT: L('مسودة', 'Draft'), SUBMITTED: L('صادر', 'Issued'), ON_HOLD_LOCAL: L('معلّق', 'On hold'), CANCELLATION_REQUESTED: L('طلب إلغاء', 'Cancellation requested'), CANCELLED: L('ملغى', 'Cancelled') })[s];
  const statusClass = (s: Status) => (s === 'DRAFT' ? 'qt-status-draft' : s === 'CANCELLED' ? 'qt-status-cancelled' : s === 'SUBMITTED' ? 'qt-status-sent' : 'qt-status-expired');
  const channelLabel = (code: string) => {
    const c = channels.find((x) => x.code === code);
    return c ? (locale === 'ar' ? c.ar : c.en) : code;
  };
  const day = (d: string | null) => (d ? d.slice(0, 10) : '—');
  const money = (v: string) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Number(v));

  function toggleSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'orderNumber' || key === 'status' ? 'asc' : 'desc' }));
    setPage(1);
  }
  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function applyFilters(next: Filters) {
    setApplied(next);
    setPage(1);
  }
  function exportHref(format: 'pdf' | 'xlsx') {
    return `/api/v1/sales/orders/export?format=${format}&lang=${locale}&ids=${encodeURIComponent([...selected].join(','))}`;
  }
  async function runBulk(action: 'archive' | 'restore') {
    setBusy(true);
    setMsg(null);
    const res = await api<{ done: string[]; skipped: Array<{ id: string; reason: string }> }>('/api/v1/sales/orders/bulk', { method: 'POST', body: { action, ids: [...selected] } });
    setBusy(false);
    if (!res.ok) {
      setMsg(res.message);
      return;
    }
    const first = res.data.skipped[0]?.reason;
    setMsg(`${L('تم', 'Done')}: ${res.data.done.length} · ${L('تم تخطي', 'Skipped')}: ${res.data.skipped.length}${first ? ` (${first})` : ''}`);
    setSelected(new Set());
    setReloadKey((k) => k + 1);
  }
  async function rowAction(id: string, path: 'archive' | 'restore') {
    setOpenRow(null);
    setBusy(true);
    const res = await api(`/api/v1/sales/orders/${id}/${path}`, { method: 'POST' });
    setBusy(false);
    setMsg(res.ok ? (path === 'archive' ? L('نُقل إلى المهملات', 'Moved to trash') : L('تمت الاستعادة', 'Restored')) : res.message);
    setReloadKey((k) => k + 1);
  }

  const presets: Array<['today' | 'yesterday' | '7d' | '30d' | 'month' | 'lastMonth' | 'all', string, string]> = [
    ['today', 'اليوم', 'Today'], ['yesterday', 'أمس', 'Yesterday'], ['7d', 'آخر 7 أيام', 'Last 7 days'], ['30d', 'آخر 30 يوماً', 'Last 30 days'],
    ['month', 'هذا الشهر', 'This month'], ['lastMonth', 'الشهر الماضي', 'Last month'], ['all', 'كل الفترات', 'All periods'],
  ];

  return (
    <section className="qt-grid" aria-label={L('أوامر البيع', 'Sales orders')}>
      <div className="qt-counters" role="group" aria-label={L('عدّادات الحالة', 'Status counters')}>
        {counters && (
          <>
            <button type="button" className={`qt-chip${applied.status === 'DRAFT' ? ' is-on' : ''}`} onClick={() => applyFilters({ ...applied, status: applied.status === 'DRAFT' ? '' : 'DRAFT' })}>{L('مسودات', 'Drafts')} <strong>{counters.drafts}</strong></button>
            <button type="button" className={`qt-chip${applied.status === 'SUBMITTED' ? ' is-on' : ''}`} onClick={() => applyFilters({ ...applied, status: applied.status === 'SUBMITTED' ? '' : 'SUBMITTED' })}>{L('صادرة', 'Issued')} <strong>{counters.issued}</strong></button>
            <button type="button" className={`qt-chip${applied.status === 'ON_HOLD_LOCAL' ? ' is-on' : ''}`} onClick={() => applyFilters({ ...applied, status: applied.status === 'ON_HOLD_LOCAL' ? '' : 'ON_HOLD_LOCAL' })}>{L('معلّقة', 'On hold')} <strong>{counters.onHold}</strong></button>
            <button type="button" className={`qt-chip${applied.status === 'CANCELLATION_REQUESTED' ? ' is-on' : ''}`} onClick={() => applyFilters({ ...applied, status: applied.status === 'CANCELLATION_REQUESTED' ? '' : 'CANCELLATION_REQUESTED' })}>{L('طلبات إلغاء', 'Cancellation requests')} <strong>{counters.cancellationRequested}</strong></button>
            <button type="button" className={`qt-chip${applied.status === 'CANCELLED' ? ' is-on' : ''}`} onClick={() => applyFilters({ ...applied, status: applied.status === 'CANCELLED' ? '' : 'CANCELLED' })}>{L('ملغاة', 'Cancelled')} <strong>{counters.cancelled}</strong></button>
          </>
        )}
      </div>

      <div className="qt-toolbar">
        <div className="qt-toolbar-icons">
          {canManage && (
            <Link className="btn btn-primary qt-add" href="/admin/sales/orders/new" aria-label={L('أمر بيع جديد', 'New sales order')} title={L('أمر بيع جديد', 'New sales order')}>+</Link>
          )}
          <div className="qt-viewmenu">
            <button type="button" className="btn" aria-haspopup="menu" aria-expanded={viewMenuOpen} onClick={() => setViewMenuOpen((o) => !o)}>
              {view === 'active' ? L('أوامر البيع النشطة', 'Active sales orders') : L('أوامر البيع في المهملات', 'Sales orders in trash')}
            </button>
            {viewMenuOpen && (
              <div className="qt-menu" role="menu">
                <button type="button" role="menuitemradio" aria-checked={view === 'active'} className="qt-menuitem" onClick={() => { setView('active'); setPage(1); setViewMenuOpen(false); setSelected(new Set()); }}>
                  {view === 'active' ? '✓ ' : ''}{L('أوامر البيع النشطة', 'Active sales orders')}
                </button>
                <button type="button" role="menuitemradio" aria-checked={view === 'archived'} className="qt-menuitem" onClick={() => { setView('archived'); setPage(1); setViewMenuOpen(false); setSelected(new Set()); }}>
                  {view === 'archived' ? '✓ ' : ''}{L('أوامر البيع في المهملات', 'Sales orders in trash')}
                </button>
              </div>
            )}
          </div>
        </div>
        <form className="qt-search" role="search" onSubmit={(e) => { e.preventDefault(); setQ(search.trim()); setPage(1); }}>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={L('ابحث في أوامر البيع (الرقم، العميل، الهاتف، عرض السعر)', 'Search sales orders (number, customer, phone, quotation)')} aria-label={L('بحث', 'Search')} maxLength={80} />
          <button type="submit" className="qt-iconbtn" aria-label={L('بحث', 'Search')}>⌕</button>
        </form>
        <div className="qt-toolbar-icons">
          <div className="qt-viewmenu">
            <button type="button" className="qt-iconbtn" aria-label={L('الأعمدة الظاهرة', 'Visible columns')} title={L('الأعمدة الظاهرة', 'Visible columns')} aria-haspopup="menu" aria-expanded={columnsOpen} onClick={() => setColumnsOpen((o) => !o)}>☰</button>
            {columnsOpen && (
              <div className="qt-popover qt-menu-columns" role="menu">
                {COLUMNS.map((c) => (
                  <label key={c.key} className="qt-menuitem">
                    <input type="checkbox" checked={visible[c.key]} onChange={(e) => setVisible((v) => ({ ...v, [c.key]: e.target.checked }))} /> {labels[c.key]}
                  </label>
                ))}
                <button type="button" className="qt-menuitem" onClick={() => setVisible(defaultVisible())}>{L('إعادة إلى الافتراضي', 'Reset to default')}</button>
              </div>
            )}
          </div>
          <button type="button" className="qt-iconbtn" aria-expanded={filtersOpen} aria-label={L('الفلاتر', 'Filters')} onClick={() => setFiltersOpen((o) => !o)}>{filtersOpen ? '⌃' : '⌄'}</button>
        </div>
      </div>

      {filtersOpen && (
        <div className="qt-filters" role="region" aria-label={L('الفلاتر', 'Filters')}>
          <div className="qt-filter-col">
            <div className="qt-filter-title">{L('الفلاتر', 'Filters')}</div>
            <div className="qt-form-grid">
              <label className="qt-field">{L('الحالة', 'Status')}
                <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
                  <option value="">{L('كل الحالات', 'All statuses')}</option>
                  <option value="DRAFT">{statusLabel('DRAFT')}</option>
                  <option value="SUBMITTED">{statusLabel('SUBMITTED')}</option>
                  <option value="ON_HOLD_LOCAL">{statusLabel('ON_HOLD_LOCAL')}</option>
                  <option value="CANCELLATION_REQUESTED">{statusLabel('CANCELLATION_REQUESTED')}</option>
                  <option value="CANCELLED">{statusLabel('CANCELLED')}</option>
                </select>
              </label>
              <label className="qt-field">{L('العميل', 'Customer')}
                <select value={draft.customerId} onChange={(e) => setDraft({ ...draft, customerId: e.target.value })}>
                  <option value="">{L('كل العملاء', 'All customers')}</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </label>
              <label className="qt-field">{L('إشعار التسليم', 'Delivery notice')}
                <select value={draft.deliveryNotice} onChange={(e) => setDraft({ ...draft, deliveryNotice: e.target.value as Filters['deliveryNotice'] })}>
                  <option value="any">{L('كل الأوامر', 'All orders')}</option>
                  <option value="with">{L('مع إشعار تسليم', 'With delivery notice')}</option>
                  <option value="without">{L('بدون إشعار تسليم', 'Without delivery notice')}</option>
                </select>
              </label>
              <label className="qt-field">{L('قناة البيع', 'Sales channel')}
                <select value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value })}>
                  <option value="">{L('كل القنوات', 'All channels')}</option>
                  {channels.map((c) => <option key={c.code} value={c.code}>{locale === 'ar' ? c.ar : c.en}</option>)}
                </select>
              </label>
            </div>
          </div>
          <div className="qt-filter-col">
            <div className="qt-filter-title">{L('نطاق التاريخ', 'Date range')}</div>
            <label className="qt-field">{L('النطاق', 'Range')}
              <select value={draft.dateField} onChange={(e) => setDraft({ ...draft, dateField: e.target.value as Filters['dateField'] })}>
                <option value="issue">{L('تاريخ الإصدار', 'Issue date')}</option>
                <option value="created">{L('تاريخ الإنشاء', 'Created date')}</option>
                <option value="updated">{L('تاريخ التحديث', 'Updated date')}</option>
              </select>
            </label>
            <div className="qt-presets">
              {presets.map(([key, ar, en]) => (
                <button key={key} type="button" className="qt-chip" onClick={() => { const r = presetRange(key); setDraft({ ...draft, ...r }); }}>{L(ar, en)}</button>
              ))}
            </div>
            <div className="qt-daterow">
              <label className="qt-field">{L('من', 'From')}<input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
              <label className="qt-field">{L('إلى', 'To')}<input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
            </div>
            <div className="qt-filter-actions">
              <button type="button" className="btn" onClick={() => { setDraft(EMPTY); applyFilters(EMPTY); }}>{L('مسح', 'Clear')}</button>
              <button type="button" className="btn btn-primary" onClick={() => applyFilters(draft)}>{L('تطبيق', 'Apply')}</button>
            </div>
          </div>
        </div>
      )}

      {selected.size > 0 && (
        <div className="qt-bulk" role="region" aria-label={L('إجراءات جماعية', 'Bulk actions')}>
          <strong>{selected.size} {L('محدد', 'selected')}</strong>
          <a className="btn" href={exportHref('pdf')}>{L('تنزيل PDF', 'Download PDF')}</a>
          <a className="btn" href={exportHref('xlsx')}>{L('تصدير Excel', 'Export Excel')}</a>
          {canManage && view === 'active' && <button type="button" className="btn" disabled={busy} onClick={() => runBulk('archive')}>{L('نقل المسودات إلى المهملات', 'Move drafts to trash')}</button>}
          {canManage && view === 'archived' && <button type="button" className="btn" disabled={busy} onClick={() => runBulk('restore')}>{L('استعادة', 'Restore')}</button>}
          <button type="button" className="btn" disabled={busy} onClick={() => setSelected(new Set())}>{L('مسح التحديد', 'Clear selection')}</button>
        </div>
      )}
      {msg && <div role="status" className="qt-bulk-msg">{msg}</div>}
      {error && <div role="alert" className="adm-empty">{error}</div>}

      <div className="qt-tablewrap">
        <table className="qt-table">
          <thead>
            <tr>
              <th className="qt-check">
                <input
                  type="checkbox"
                  aria-label={L('تحديد الكل', 'Select all')}
                  checked={allSelected}
                  onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...rows.map((r) => r.id)]) : new Set([...selected].filter((id) => !rows.some((r) => r.id === id))))}
                />
              </th>
              {visibleCols.map((c) => (
                <th key={c.key} aria-sort={c.sort && sort.key === c.sort ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sort ? (
                    <button type="button" className="qt-sort" onClick={() => toggleSort(c.sort!)}>
                      {labels[c.key]} {sort.key === c.sort ? (sort.dir === 'asc' ? '↑' : '↓') : '↕'}
                    </button>
                  ) : (
                    labels[c.key]
                  )}
                </th>
              ))}
              <th aria-label={L('إجراءات', 'Actions')} />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading && (
              <tr><td colSpan={visibleCols.length + 2} className="muted">{view === 'archived' ? L('لا توجد أوامر في المهملات.', 'No sales orders in the trash.') : L('لا توجد أوامر بيع مطابقة.', 'No matching sales orders.')}</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className={selected.has(r.id) ? 'is-selected' : undefined}>
                <td className="qt-check">
                  <input type="checkbox" aria-label={`${L('تحديد', 'Select')} ${r.orderNumber}`} checked={selected.has(r.id)} onChange={() => toggleRow(r.id)} />
                </td>
                {visibleCols.map((c) => (
                  <td key={c.key}>{cell(c.key, r)}</td>
                ))}
                <td className="qt-more">
                  <div className="qt-viewmenu">
                    <button type="button" className="qt-iconbtn" aria-label={`${L('إجراءات', 'Actions')} ${r.orderNumber}`} aria-haspopup="menu" aria-expanded={openRow === r.id} onClick={() => setOpenRow(openRow === r.id ? null : r.id)}>⋯</button>
                    {openRow === r.id && (
                      <div className="qt-menu" role="menu">
                        <Link className="qt-menuitem" role="menuitem" href={`/admin/sales/orders/${r.id}`}>{L('عرض', 'View')}</Link>
                        {canManage && r.status === 'DRAFT' && r.archivedAt === null && (
                          <>
                            <Link className="qt-menuitem" role="menuitem" href={`/admin/sales/orders/${r.id}`}>{L('تعديل', 'Edit')}</Link>
                            <Link className="qt-menuitem" role="menuitem" href={`/admin/sales/orders/${r.id}`}>{L('إصدار أمر البيع', 'Issue sales order')}</Link>
                            <button type="button" role="menuitem" className="qt-menuitem qt-danger" onClick={() => rowAction(r.id, 'archive')}>{L('نقل إلى المهملات', 'Move to trash')}</button>
                          </>
                        )}
                        {canManage && r.archivedAt && (
                          <button type="button" role="menuitem" className="qt-menuitem" onClick={() => rowAction(r.id, 'restore')}>{L('استعادة', 'Restore')}</button>
                        )}
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="qt-footer">
        <span>
          {L('الصفحة', 'Page')} {page} {L('من', 'of')} {pages} · {total} {L('أمر', 'orders')}
        </span>
        <span className="qt-pager">
          <button type="button" className="btn" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>{L('السابق', 'Previous')}</button>
          <button type="button" className="btn" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>{L('التالي', 'Next')}</button>
        </span>
      </div>
    </section>
  );

  function cell(key: ColumnKey, r: Row) {
    switch (key) {
      case 'number':
        return <Link href={`/admin/sales/orders/${r.id}`} className="qt-link" dir="ltr">{r.orderNumber}</Link>;
      case 'quotation':
        return r.quotationNumber ? <span dir="ltr">{r.quotationNumber}</span> : '—';
      case 'customer':
        return (<><div>{r.customerName ?? '—'}</div><div className="qt-sub" dir="ltr">{r.customerPhone}</div></>);
      case 'lines':
        return <span>{r.lineCount} · {r.unitCount}</span>;
      case 'currency':
        return r.currency;
      case 'issue':
        return day(r.issueDate);
      case 'delivery':
        return day(r.deliveryDate);
      case 'status':
        return (<><span className={`qt-status ${statusClass(r.status)}`}>{statusLabel(r.status)}</span>{r.awaitingSupply && <div className="qt-sub qt-warn">{L('بانتظار التوريد', 'Awaiting supply')}</div>}</>);
      case 'channel':
        return channelLabel(r.salesChannel);
      case 'notice':
        return r.deliveryNotice ? (<><div dir="ltr">{r.deliveryNotice.number}</div><div className="qt-sub">{r.deliveryNotice.status}</div></>) : '—';
      case 'invoices':
        return r.invoiceCount;
      case 'total':
        return <span className="num">{money(r.totalCod)}</span>;
      case 'created':
        return day(r.submittedAt);
      case 'updated':
        return day(r.updatedAt);
    }
  }
}
