'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client-api';

type Row = {
  id: string;
  quotationNumber: string;
  status: string;
  customerId: string;
  customerPhone: string;
  customerName: string | null;
  convertedOrderNumber: string | null;
  itemCount: number;
  currency: string;
  subtotal: string;
  issueDate: string;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
};
type Customer = { id: string; label: string };
type ListResult = { total: number; items: Row[] };

type ColumnKey = 'number' | 'order' | 'customer' | 'items' | 'currency' | 'issueDate' | 'validUntil' | 'status' | 'total' | 'createdAt' | 'updatedAt';
type SortKey = 'number' | 'customer' | 'issueDate' | 'validUntil' | 'status' | 'total' | 'createdAt' | 'updatedAt';
type Preset = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'all';
type Filters = { status: string; customerId: string; dateField: 'issue' | 'created' | 'updated'; preset: Preset; from: string; to: string };

const STORAGE_KEY = 'supplynest.quotations.columns.v1';
const PAGE_SIZE = 25;
const STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED', 'CANCELLED'] as const;
const PRESETS: Preset[] = ['today', 'yesterday', 'last7', 'last30', 'thisMonth', 'lastMonth', 'all'];
const EMPTY: Filters = { status: '', customerId: '', dateField: 'issue', preset: 'all', from: '', to: '' };

/** Column order and defaults follow the approved Quotations design (screenshots in UPDATE_REQUIREMENTS/02-Quotations.docx). */
const COLUMNS: { key: ColumnKey; sort?: SortKey; defaultOn: boolean }[] = [
  { key: 'number', sort: 'number', defaultOn: true },
  { key: 'order', defaultOn: true },
  { key: 'customer', sort: 'customer', defaultOn: true },
  { key: 'items', defaultOn: true },
  { key: 'currency', defaultOn: false },
  { key: 'issueDate', sort: 'issueDate', defaultOn: true },
  { key: 'validUntil', sort: 'validUntil', defaultOn: true },
  { key: 'status', sort: 'status', defaultOn: true },
  { key: 'total', sort: 'total', defaultOn: true },
  { key: 'createdAt', sort: 'createdAt', defaultOn: false },
  { key: 'updatedAt', sort: 'updatedAt', defaultOn: false },
];

function defaultVisible(): Record<ColumnKey, boolean> {
  return Object.fromEntries(COLUMNS.map((c) => [c.key, c.defaultOn])) as Record<ColumnKey, boolean>;
}

/** Baghdad calendar day (UTC+3) as YYYY-MM-DD, offset by whole days. */
function baghdadDay(offsetDays = 0): string {
  const d = new Date(Date.now() + 3 * 3600 * 1000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}
function presetRange(p: Preset): { from: string; to: string } {
  if (p === 'today') return { from: baghdadDay(), to: baghdadDay() };
  if (p === 'yesterday') return { from: baghdadDay(-1), to: baghdadDay(-1) };
  if (p === 'last7') return { from: baghdadDay(-6), to: baghdadDay() };
  if (p === 'last30') return { from: baghdadDay(-29), to: baghdadDay() };
  if (p === 'thisMonth') return { from: `${baghdadDay().slice(0, 8)}01`, to: baghdadDay() };
  if (p === 'lastMonth') {
    const first = new Date(`${baghdadDay().slice(0, 8)}01T00:00:00Z`);
    const lastPrev = new Date(first.getTime() - 86400000);
    return { from: `${lastPrev.toISOString().slice(0, 8)}01`, to: lastPrev.toISOString().slice(0, 10) };
  }
  return { from: '', to: '' };
}

export function QuotationsGrid({
  locale,
  customers,
  canManage,
}: {
  locale: 'ar' | 'en';
  customers: Customer[];
  canManage: boolean;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [view, setView] = useState<'active' | 'archived'>('active');
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<Record<ColumnKey, boolean>>(defaultVisible);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'createdAt', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reloadKey, setReloadKey] = useState(0);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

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
      const sp = new URLSearchParams({ view, sort: sort.key, dir: sort.dir, page: String(page), pageSize: String(PAGE_SIZE) });
      if (q) sp.set('q', q);
      if (applied.status) sp.set('status', applied.status);
      if (applied.customerId) sp.set('customerId', applied.customerId);
      if (applied.from) sp.set('from', applied.from);
      if (applied.to) sp.set('to', applied.to);
      sp.set('dateField', applied.dateField);
      const res = await api<ListResult>(`/api/v1/sales/quotations?${sp.toString()}`);
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setRows(res.data.items);
      setTotal(res.data.total);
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
    order: L('أمر البيع', 'Sales order'),
    customer: L('العميل', 'Customer'),
    items: L('المنتجات', 'Items'),
    currency: L('العملة', 'Currency'),
    issueDate: L('الإصدار', 'Issued'),
    validUntil: L('الصلاحية', 'Valid until'),
    status: L('الحالة', 'Status'),
    total: L('الإجمالي', 'Total'),
    createdAt: L('تاريخ الإنشاء', 'Created'),
    updatedAt: L('تاريخ التحديث', 'Updated'),
  };
  const statusLabel: Record<string, string> = {
    DRAFT: L('مسودة', 'Draft'),
    SENT: L('صادر', 'Sent'),
    ACCEPTED: L('مقبول', 'Accepted'),
    REJECTED: L('مرفوض', 'Rejected'),
    EXPIRED: L('منتهي', 'Expired'),
    CONVERTED: L('محوّل', 'Converted'),
    CANCELLED: L('ملغى', 'Cancelled'),
  };
  const presetLabel: Record<Preset, string> = {
    today: L('اليوم', 'Today'),
    yesterday: L('أمس', 'Yesterday'),
    last7: L('آخر 7 أيام', 'Last 7 days'),
    last30: L('آخر 30 يوماً', 'Last 30 days'),
    thisMonth: L('هذا الشهر', 'This month'),
    lastMonth: L('الشهر الماضي', 'Last month'),
    all: L('كل الفترات', 'All periods'),
  };

  const dateText = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Baghdad' }) : '—');
  const amount = (v: string) => Number(v).toLocaleString('en-US');

  function cell(r: Row, key: ColumnKey) {
    switch (key) {
      case 'number':
        return <Link className="qt-link code" href={`/admin/sales/quotations/${r.id}`}>{r.quotationNumber}</Link>;
      case 'order':
        return r.convertedOrderNumber ? <span className="code">{r.convertedOrderNumber}</span> : <span className="muted">—</span>;
      case 'customer':
        return (
          <span>
            {r.customerName ?? '—'}
            <span className="qt-sub code">{r.customerPhone}</span>
          </span>
        );
      case 'items':
        return <span className="num">{r.itemCount}</span>;
      case 'currency':
        return r.currency;
      case 'issueDate':
        return dateText(r.issueDate);
      case 'validUntil':
        return dateText(r.validUntil);
      case 'status':
        return <span className={`qt-status qt-status-${r.status.toLowerCase()}`}>{statusLabel[r.status] ?? r.status}</span>;
      case 'total':
        return <span className="num code">{amount(r.subtotal)}</span>;
      case 'createdAt':
        return dateText(r.createdAt);
      case 'updatedAt':
        return dateText(r.updatedAt);
    }
  }

  function exportHref(format: 'pdf' | 'xlsx') {
    const ids = [...selected].join(',');
    return `/api/v1/sales/quotations/export?format=${format}&lang=${locale}&ids=${encodeURIComponent(ids)}`;
  }

  async function runBulk(action: 'archive' | 'restore' | 'cancel', reason?: string) {
    setBulkBusy(true);
    setBulkMsg(null);
    const ids = [...selected];
    const res = await api<{ done: string[]; skipped: Array<{ id: string; reason: string }> }>('/api/v1/sales/quotations/bulk', {
      method: 'POST',
      body: { action, ids, reason: reason ?? null },
    });
    setBulkBusy(false);
    if (!res.ok) {
      setBulkMsg(res.message);
      return;
    }
    const skipped = res.data.skipped.length;
    const first = res.data.skipped[0]?.reason;
    setBulkMsg(
      `${L('تم', 'Done')}: ${res.data.done.length} · ${L('تم تخطي', 'Skipped')}: ${skipped}${first ? ` (${first})` : ''}`,
    );
    setCancelOpen(false);
    setCancelReason('');
    setSelected(new Set());
    setReloadKey((k) => k + 1);
  }

  function toggleSort(key: SortKey) {
    setPage(1);
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'number' || key === 'customer' ? 'asc' : 'desc' }));
  }
  function toggleRow(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function applyFilters(next: Filters) {
    setApplied(next);
    setPage(1);
  }
  function choosePreset(p: Preset) {
    const r = presetRange(p);
    setDraft({ ...draft, preset: p, from: r.from, to: r.to });
  }

  return (
    <section className="qt-grid" aria-label={L('قائمة عروض الأسعار', 'Quotations list')}>
      <div className="qt-toolbar">
        <div className="qt-viewmenu">
          <button type="button" className="btn" aria-haspopup="menu" aria-expanded={viewMenuOpen} onClick={() => setViewMenuOpen((o) => !o)}>
            {view === 'active' ? L('عروض الأسعار النشطة', 'Active quotations') : L('عروض الأسعار في المهملات', 'Quotations in trash')}
          </button>
          {viewMenuOpen && (
            <div className="qt-menu" role="menu">
              <button type="button" role="menuitemradio" aria-checked={view === 'active'} className="qt-menuitem" onClick={() => { setView('active'); setPage(1); setViewMenuOpen(false); setSelected(new Set()); }}>
                {view === 'active' ? '✓ ' : ''}{L('عروض الأسعار النشطة', 'Active quotations')}
              </button>
              <button type="button" role="menuitemradio" aria-checked={view === 'archived'} className="qt-menuitem" onClick={() => { setView('archived'); setPage(1); setViewMenuOpen(false); setSelected(new Set()); }}>
                {view === 'archived' ? '✓ ' : ''}{L('عروض الأسعار في المهملات', 'Quotations in trash')}
              </button>
            </div>
          )}
        </div>
        <form className="qt-search" role="search" onSubmit={(e) => { e.preventDefault(); setPage(1); setQ(search.trim().slice(0, 80)); }}>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={L('ابحث برقم العرض أو الهاتف أو اسم العميل', 'Search by number, phone or customer name')} aria-label={L('بحث', 'Search')} maxLength={80} />
          <button type="submit" className="btn">{L('بحث', 'Search')}</button>
        </form>
        <div className="qt-toolbar-icons">
          <div className="qt-popover">
            <button type="button" className="qt-iconbtn" aria-label={L('الأعمدة الظاهرة', 'Visible columns')} title={L('الأعمدة الظاهرة', 'Visible columns')} aria-haspopup="menu" aria-expanded={columnsOpen} onClick={() => setColumnsOpen((o) => !o)}>
              ⋮⋮
            </button>
            {columnsOpen && (
              <div className="qt-menu qt-menu-columns" role="menu">
                <label className="qt-menuitem">
                  <input
                    type="checkbox"
                    checked={COLUMNS.every((c) => visible[c.key])}
                    onChange={(e) => setVisible(Object.fromEntries(COLUMNS.map((c) => [c.key, e.target.checked])) as Record<ColumnKey, boolean>)}
                  />
                  {L('تحديد الكل', 'Select all')}
                </label>
                {COLUMNS.map((c) => (
                  <label key={c.key} className="qt-menuitem">
                    <input type="checkbox" checked={visible[c.key]} onChange={(e) => setVisible({ ...visible, [c.key]: e.target.checked })} />
                    {labels[c.key]}
                  </label>
                ))}
                <button type="button" className="qt-menuitem" onClick={() => setVisible(defaultVisible())}>{L('إعادة الضبط إلى الافتراضي', 'Reset to default')}</button>
              </div>
            )}
          </div>
          <button type="button" className="qt-iconbtn" aria-label={L('إظهار الفلاتر', 'Show filters')} aria-expanded={filtersOpen} onClick={() => setFiltersOpen((o) => !o)}>
            {filtersOpen ? '⌃' : '⌄'}
          </button>
        </div>
      </div>

      {filtersOpen && (
        <div className="qt-filters">
          <div className="qt-filter-col">
            <h3 className="qt-filter-title">{L('الفلاتر', 'Filters')}</h3>
            <div className="qt-field">
              <label htmlFor="qt-f-status">{L('الحالة', 'Status')}</label>
              <select id="qt-f-status" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
                <option value="">{L('كل الحالات', 'All statuses')}</option>
                {STATUSES.map((s) => (<option key={s} value={s}>{statusLabel[s]}</option>))}
              </select>
            </div>
            <div className="qt-field">
              <label htmlFor="qt-f-customer">{L('العميل', 'Customer')}</label>
              <select id="qt-f-customer" value={draft.customerId} onChange={(e) => setDraft({ ...draft, customerId: e.target.value })}>
                <option value="">{L('كل العملاء', 'All customers')}</option>
                {customers.map((c) => (<option key={c.id} value={c.id}>{c.label}</option>))}
              </select>
            </div>
          </div>
          <div className="qt-filter-col">
            <h3 className="qt-filter-title">{L('نطاق التاريخ', 'Date range')}</h3>
            <div className="qt-field">
              <label htmlFor="qt-f-datefield">{L('النطاق', 'Range by')}</label>
              <select id="qt-f-datefield" value={draft.dateField} onChange={(e) => setDraft({ ...draft, dateField: e.target.value as Filters['dateField'] })}>
                <option value="issue">{L('تاريخ الإصدار', 'Issue date')}</option>
                <option value="created">{L('تاريخ الإنشاء', 'Created date')}</option>
                <option value="updated">{L('تاريخ التحديث', 'Updated date')}</option>
              </select>
            </div>
            <div className="qt-presets">
              {PRESETS.map((p) => (
                <button key={p} type="button" className={`qt-chip${draft.preset === p ? ' is-on' : ''}`} aria-pressed={draft.preset === p} onClick={() => choosePreset(p)}>
                  {presetLabel[p]}
                </button>
              ))}
            </div>
            <div className="qt-daterow">
              <div className="qt-field">
                <label htmlFor="qt-f-from">{L('من', 'From')}</label>
                <input id="qt-f-from" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, preset: 'all', from: e.target.value })} />
              </div>
              <div className="qt-field">
                <label htmlFor="qt-f-to">{L('إلى', 'To')}</label>
                <input id="qt-f-to" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, preset: 'all', to: e.target.value })} />
              </div>
            </div>
            <div className="qt-filter-actions">
              <button type="button" className="btn" onClick={() => { setDraft(EMPTY); applyFilters(EMPTY); }}>{L('مسح', 'Clear')}</button>
              <button type="button" className="btn btn-primary" onClick={() => applyFilters(draft)}>{L('تطبيق', 'Apply')}</button>
            </div>
          </div>
        </div>
      )}

      {error && <div role="alert" className="adm-empty">{error}</div>}
      {selected.size > 0 && (
        <div className="qt-bulk" role="region" aria-label={L('إجراءات جماعية', 'Bulk actions')}>
          <strong>{selected.size} {L('محدد', 'selected')}</strong>
          <a className="btn" href={exportHref('pdf')}>{L('تنزيل PDF', 'Download PDF')}</a>
          <a className="btn" href={exportHref('xlsx')}>{L('تصدير Excel', 'Export Excel')}</a>
          {canManage && view === 'active' && (
            <>
              <button type="button" className="btn" disabled={bulkBusy} onClick={() => runBulk('archive')}>{L('نقل إلى المهملات', 'Move to trash')}</button>
              <button type="button" className="btn btn-danger" disabled={bulkBusy} onClick={() => setCancelOpen((o) => !o)}>{L('إلغاء المحدد', 'Cancel selected')}</button>
            </>
          )}
          {canManage && view === 'archived' && (
            <button type="button" className="btn" disabled={bulkBusy} onClick={() => runBulk('restore')}>{L('استعادة', 'Restore')}</button>
          )}
          <button type="button" className="btn" disabled={bulkBusy} onClick={() => setSelected(new Set())}>{L('مسح التحديد', 'Clear selection')}</button>
          {cancelOpen && canManage && (
            <div className="qt-bulk-cancel">
              <input
                aria-label={L('سبب الإلغاء', 'Cancellation reason')}
                value={cancelReason}
                maxLength={300}
                placeholder={L('سبب الإلغاء (3 أحرف على الأقل)', 'Reason for cancellation (at least 3 characters)')}
                onChange={(e) => setCancelReason(e.target.value)}
              />
              <button type="button" className="btn btn-danger" disabled={bulkBusy || cancelReason.trim().length < 3} onClick={() => runBulk('cancel', cancelReason.trim())}>
                {L('تأكيد الإلغاء', 'Confirm cancellation')}
              </button>
            </div>
          )}
          {bulkMsg && <span role="status" className="qt-bulk-msg">{bulkMsg}</span>}
        </div>
      )}
      <div className="qt-tablewrap">
        <table className="qt-table">
          <thead>
            <tr>
              <th className="qt-check">
                <input
                  type="checkbox"
                  aria-label={L('تحديد الكل في الصفحة', 'Select all on this page')}
                  checked={allSelected}
                  onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...rows.map((r) => r.id)]) : new Set([...selected].filter((id) => !rows.some((r) => r.id === id))))}
                />
              </th>
              {visibleCols.map((c) => (
                <th key={c.key} className={c.key === 'total' || c.key === 'items' ? 'num' : undefined} aria-sort={c.sort && sort.key === c.sort ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sort ? (
                    <button type="button" className="qt-sort" onClick={() => toggleSort(c.sort!)}>
                      {labels[c.key]} {sort.key === c.sort ? (sort.dir === 'asc' ? '↑' : '↓') : '⇅'}
                    </button>
                  ) : (
                    labels[c.key]
                  )}
                </th>
              ))}
              <th className="qt-check"><span className="sr-only">{L('فتح', 'Open')}</span></th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 && (
              <tr><td colSpan={visibleCols.length + 2} className="muted">{L('جارٍ التحميل…', 'Loading…')}</td></tr>
            )}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={visibleCols.length + 2} className="muted">{view === 'archived' ? L('لا توجد عروض في المهملات.', 'No quotations in the trash.') : L('لا توجد عروض أسعار مطابقة.', 'No matching quotations.')}</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className={selected.has(r.id) ? 'is-selected' : undefined}>
                <td className="qt-check">
                  <input type="checkbox" aria-label={`${L('تحديد', 'Select')} ${r.quotationNumber}`} checked={selected.has(r.id)} onChange={() => toggleRow(r.id)} />
                </td>
                {visibleCols.map((c) => (
                  <td key={c.key} className={c.key === 'total' || c.key === 'items' ? 'num' : undefined}>{cell(r, c.key)}</td>
                ))}
                <td className="qt-check">
                  <Link className="qt-more" href={`/admin/sales/quotations/${r.id}`} aria-label={`${L('فتح', 'Open')} ${r.quotationNumber}`}>⋯</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="qt-footer">
        <span>
          {L('الصفحة', 'Page')} {page} {L('من', 'of')} {pages} · {total} {L('عرض', 'quotations')}
          {selected.size > 0 && ` · ${selected.size} ${L('محدد', 'selected')}`}
        </span>
        <span className="qt-pager">
          <button type="button" className="btn" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>{L('السابق', 'Previous')}</button>
          <button type="button" className="btn" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>{L('التالي', 'Next')}</button>
        </span>
      </div>
      {!canManage && <p className="muted qt-note">{L('عرض للقراءة فقط.', 'Read-only access.')}</p>}
    </section>
  );
}

