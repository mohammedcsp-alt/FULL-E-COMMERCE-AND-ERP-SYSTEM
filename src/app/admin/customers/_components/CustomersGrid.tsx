'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StatusBadge } from '@/components/ui';
import { api } from '@/lib/client-api';
import type { Locale } from '@/lib/i18n';
import { CustomerForm } from './CustomerForm';
import { CustomerImportDialog } from './CustomerImportDialog';
import { customerLabelFns, type CustomerLabels } from './labels';
import { formatBaghdad, presetRange, type CustomerRow, type GridPerms, type Option, type Preset } from './model';

type ColumnKey =
  | 'publicId'
  | 'code'
  | 'name'
  | 'loginPhone'
  | 'priceList'
  | 'category'
  | 'companyPhones'
  | 'contacts'
  | 'status'
  | 'country'
  | 'city'
  | 'email'
  | 'createdAt'
  | 'updatedAt';

type SortKey = 'code' | 'name' | 'status' | 'createdAt' | 'updatedAt' | 'phone';

const STORAGE_KEY = 'supplynest.customers.columns.v1';
const PAGE_SIZE = 25;

/** Column order and defaults follow the approved design. Price slider is not part of the current data model (see report). */
const COLUMNS: { key: ColumnKey; sort?: SortKey; defaultOn: boolean }[] = [
  { key: 'publicId', defaultOn: false },
  { key: 'code', sort: 'code', defaultOn: true },
  { key: 'name', sort: 'name', defaultOn: true },
  { key: 'loginPhone', sort: 'phone', defaultOn: false },
  { key: 'priceList', defaultOn: true },
  { key: 'category', defaultOn: true },
  { key: 'companyPhones', defaultOn: true },
  { key: 'contacts', defaultOn: true },
  { key: 'status', sort: 'status', defaultOn: true },
  { key: 'country', defaultOn: false },
  { key: 'city', defaultOn: false },
  { key: 'email', defaultOn: false },
  { key: 'createdAt', sort: 'createdAt', defaultOn: true },
  { key: 'updatedAt', sort: 'updatedAt', defaultOn: false },
];

type Filters = {
  status: string;
  categoryId: string;
  dateField: 'created' | 'updated';
  preset: Preset | '';
  from: string;
  to: string;
  fromTime: string;
  toTime: string;
};

const EMPTY_FILTERS: Filters = { status: '', categoryId: '', dateField: 'created', preset: 'all', from: '', to: '', fromTime: '', toTime: '' };
const STATUSES = ['ACTIVE', 'APPROVAL_PENDING', 'REGISTERED', 'SUSPENDED', 'REJECTED'] as const;
const PRESETS: Preset[] = ['today', 'yesterday', 'last7', 'last30', 'thisMonth', 'lastMonth', 'all'];

function defaultVisible(): Record<ColumnKey, boolean> {
  return Object.fromEntries(COLUMNS.map((c) => [c.key, c.defaultOn])) as Record<ColumnKey, boolean>;
}

export function CustomersGrid({
  locale,
  labels,
  categories,
  governorates,
  priceLevels,
  perms,
}: {
  locale: Locale;
  labels: CustomerLabels;
  categories: Option[];
  governorates: Option[];
  priceLevels: Option[];
  perms: GridPerms;
}) {
  const [view, setView] = useState<'active' | 'deleted'>('active');
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<Record<ColumnKey, boolean>>(defaultVisible);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'createdAt', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [formMode, setFormMode] = useState<null | { mode: 'create' } | { mode: 'edit'; id: string }>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fns = customerLabelFns(locale === 'ar' ? 'ar' : 'en');
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLDivElement>(null);

  // Restore column choices saved in this browser. Writing starts only after restore, so defaults never overwrite a saved choice.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<Record<ColumnKey, boolean>>;
        setVisible({ ...defaultVisible(), ...saved });
      }
    } catch {
      // Ignore unreadable preferences and keep defaults.
    }
    setPrefsLoaded(true);
  }, []);

  useEffect(() => {
    if (!prefsLoaded) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(visible));
    } catch {
      // Storage may be unavailable (private mode); preferences then last for this page view only.
    }
  }, [visible, prefsLoaded]);

  // Debounced search.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [search]);

  // Close small menus on outside click or Escape.
  useEffect(() => {
    function onDown(e: MouseEvent) {
      const target = e.target as Node;
      if (viewMenuRef.current && !viewMenuRef.current.contains(target)) setViewMenuOpen(false);
      if (columnsRef.current && !columnsRef.current.contains(target)) setColumnsOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setViewMenuOpen(false);
        setColumnsOpen(false);
      }
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const queryString = useMemo(() => {
    const p = new URLSearchParams({ view, q, sort: sort.key, dir: sort.dir, page: String(page), pageSize: String(PAGE_SIZE) });
    if (applied.status) p.set('status', applied.status);
    if (applied.categoryId) p.set('categoryId', applied.categoryId);
    p.set('dateField', applied.dateField);
    if (applied.from) p.set('from', applied.from);
    if (applied.to) p.set('to', applied.to);
    if (applied.from || applied.to) {
      if (applied.fromTime) p.set('fromTime', applied.fromTime);
      if (applied.toTime) p.set('toTime', applied.toTime);
    }
    return p.toString();
  }, [view, q, sort, page, applied]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api<{ items: CustomerRow[] }>(`/api/v1/admin/customers?${queryString}`).then((res) => {
      if (!active) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.message || labels.loadError);
        setRows([]);
        setTotal(0);
        return;
      }
      setError(null);
      setRows(res.data.items);
      setTotal(Number(res.meta?.total ?? 0));
    });
    return () => {
      active = false;
    };
  }, [queryString, refreshKey, labels.loadError]);

  useEffect(() => {
    setSelected(new Set());
  }, [queryString]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const activeFilterCount = [applied.status, applied.categoryId, applied.from || applied.to ? 'date' : ''].filter(Boolean).length;

  function applyFilters() {
    setApplied(draft);
    setPage(1);
  }

  function clearFilters() {
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setPage(1);
  }

  function choosePreset(preset: Preset) {
    const r = presetRange(preset);
    setDraft((d) => ({ ...d, preset, from: r.from, to: r.to, fromTime: '', toTime: '' }));
  }

  function toggleSort(key: SortKey) {
    setSort((s) => {
      if (s.key === key) return { key, dir: s.dir === 'asc' ? 'desc' : 'asc' };
      const dir = key === 'createdAt' || key === 'updatedAt' ? 'desc' : 'asc';
      return { key, dir };
    });
    setPage(1);
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const allOnPageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  function toggleSelectAll() {
    setSelected(allOnPageSelected ? new Set() : new Set(rows.map((r) => r.id)));
  }

  async function archive(ids: string[]) {
    const deleted = view === 'active';
    const message = deleted ? labels.archiveConfirm : labels.restoreConfirm;
    if (!window.confirm(message)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await api<{ changed: number; skipped: number }>('/api/v1/admin/customers/archive', { method: 'POST', body: { ids, deleted } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || labels.genericError);
      return;
    }
    setSelected(new Set());
    setNotice(labels.saved);
    setRefreshKey((k) => k + 1);
  }

  function cell(key: ColumnKey, r: CustomerRow) {
    switch (key) {
      case 'publicId':
        return <span className="cust-code">{r.id}</span>;
      case 'code':
        return <span className="cust-code">{r.customerCode ?? '—'}</span>;
      case 'name':
        return (
          <>
            <Link className="cust-name" href={`/admin/customers/${r.id}`}>
              {r.displayName ?? '—'}
            </Link>
            <span className="cust-sub">{r.customerCode ?? ''}</span>
          </>
        );
      case 'loginPhone':
        return <span className="cust-code" dir="ltr">{r.phone}</span>;
      case 'priceList':
        return r.priceLevel ? r.priceLevel.name : <span className="cust-muted">—</span>;
      case 'category':
        return r.category ? r.category.name : <span className="cust-muted">—</span>;
      case 'companyPhones': {
        const phones = [r.companyPhone1, r.companyPhone2].filter(Boolean);
        return phones.length ? <span dir="ltr">{phones.join(' / ')}</span> : <span className="cust-muted">—</span>;
      }
      case 'contacts':
        return <span className="cust-contacts">{r.contactsCount}</span>;
      case 'status':
        return <StatusBadge status={r.status} />;
      case 'country':
        return r.countryCode === 'IQ' ? labels.countryIraq : r.countryCode;
      case 'city':
        return r.governorate ? r.governorate.name : <span className="cust-muted">—</span>;
      case 'email':
        return r.companyEmail ? <span dir="ltr">{r.companyEmail}</span> : <span className="cust-muted">—</span>;
      case 'createdAt':
        return formatBaghdad(r.createdAt, locale);
      case 'updatedAt':
        return formatBaghdad(r.updatedAt, locale);
      default:
        return null;
    }
  }

  const headerLabel: Record<ColumnKey, string> = {
    publicId: labels.colPublicId,
    code: labels.colCode,
    name: labels.colName,
    loginPhone: labels.colLoginPhone,
    priceList: labels.colPriceList,
    category: labels.colCategory,
    companyPhones: labels.colCompanyPhones,
    contacts: labels.colContacts,
    status: labels.colStatus,
    country: labels.colCountry,
    city: labels.colCity,
    email: labels.colEmail,
    createdAt: labels.colCreated,
    updatedAt: labels.colUpdated,
  };

  const shownColumns = COLUMNS.filter((c) => visible[c.key]);
  const selectedCount = selected.size;
  const isDeletedView = view === 'deleted';

  return (
    <div className="cust-grid">
      {notice ? <div className="alert alert-ok" role="status">{notice}</div> : null}
      {error ? <div className="alert alert-error" role="alert">{error}</div> : null}

      <div className="cust-toolbar">
        {perms.create ? (
          <button type="button" className="cust-iconbtn cust-plus" aria-label={labels.add} title={labels.add} onClick={() => setFormMode({ mode: 'create' })}>
            <span aria-hidden="true" style={{ fontSize: 20, lineHeight: 1 }}>+</span>
          </button>
        ) : null}

        <div className="cust-viewmenu" ref={viewMenuRef} style={{ position: 'relative' }}>
          <button type="button" className="btn" aria-haspopup="menu" aria-expanded={viewMenuOpen} onClick={() => setViewMenuOpen((o) => !o)}>
            {isDeletedView ? labels.viewDeleted : labels.viewActive} ▾
          </button>
          {viewMenuOpen ? (
            <div className="cust-menu" role="menu" style={{ inlineSize: 'max-content' }}>
              <button type="button" role="menuitemradio" aria-checked={!isDeletedView} onClick={() => { setView('active'); setPage(1); setViewMenuOpen(false); }}>
                {labels.viewActive}
              </button>
              <button type="button" role="menuitemradio" aria-checked={isDeletedView} onClick={() => { setView('deleted'); setPage(1); setViewMenuOpen(false); }}>
                {labels.viewDeleted}
              </button>
              {perms.create ? (
                <>
                  <hr />
                  <button type="button" role="menuitem" onClick={() => { setViewMenuOpen(false); setImportOpen(true); }}>
                    {labels.importAction}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="cust-search">
          <input type="search" aria-label={labels.searchLabel} placeholder={labels.search} value={search} maxLength={80} onChange={(e) => setSearch(e.target.value)} />
        </div>

        <div className="cust-columns" ref={columnsRef} style={{ position: 'relative' }}>
          <button type="button" className="cust-iconbtn" aria-label={labels.columns} title={labels.columns} aria-haspopup="menu" aria-expanded={columnsOpen} onClick={() => setColumnsOpen((o) => !o)}>
            ⋮⋮
          </button>
          {columnsOpen ? (
            <div className="cust-menu" role="menu" aria-label={labels.columns}>
              <div className="cust-menu-scroll">
                {COLUMNS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={visible[c.key]}
                    onClick={() => setVisible((v) => ({ ...v, [c.key]: !v[c.key] }))}
                  >
                    <span>{headerLabel[c.key]}</span>
                    <span aria-hidden="true">{visible[c.key] ? '☑' : '☐'}</span>
                  </button>
                ))}
              </div>
              <hr />
              <button type="button" role="menuitem" onClick={() => setVisible(defaultVisible())}>
                {labels.resetColumns}
              </button>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className="cust-iconbtn"
          aria-label={labels.filters}
          title={labels.filters}
          aria-expanded={filtersOpen}
          aria-controls="cust-filter-panel"
          onClick={() => setFiltersOpen((o) => !o)}
        >
          {filtersOpen ? '⌃' : '⌄'}
          {activeFilterCount ? <span className="cust-sub" style={{ marginInlineStart: 4 }}>{activeFilterCount}</span> : null}
        </button>
      </div>

      {filtersOpen ? (
        <div id="cust-filter-panel" className="cust-filters">
          <div className="cust-section">
            <h3>{labels.filters}</h3>
            <div className="field">
              <label htmlFor="cust-f-category">{labels.filterCategory}</label>
              <select id="cust-f-category" value={draft.categoryId} onChange={(e) => setDraft((d) => ({ ...d, categoryId: e.target.value }))}>
                <option value="">{labels.filterAllCategories}</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cust-f-status">{labels.filterStatus}</label>
              <select id="cust-f-status" value={draft.status} onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}>
                <option value="">{labels.filterAllStatuses}</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s === 'ACTIVE' ? labels.statusActive : s === 'APPROVAL_PENDING' ? labels.statusApprovalPending : s === 'REGISTERED' ? labels.statusRegistered : s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="cust-section">
            <h3>{labels.dateRange}</h3>
            <div className="field">
              <label htmlFor="cust-f-datefield">{labels.dateField}</label>
              <select id="cust-f-datefield" value={draft.dateField} onChange={(e) => setDraft((d) => ({ ...d, dateField: e.target.value as Filters['dateField'] }))}>
                <option value="created">{labels.dateCreated}</option>
                <option value="updated">{labels.dateUpdated}</option>
              </select>
            </div>
            <div className="cust-presets" role="group" aria-label={labels.dateRange}>
              {PRESETS.map((p) => (
                <button key={p} type="button" className="cust-chip" aria-pressed={draft.preset === p} onClick={() => choosePreset(p)}>
                  {p === 'today' ? labels.presetToday : p === 'yesterday' ? labels.presetYesterday : p === 'last7' ? labels.presetLast7 : p === 'last30' ? labels.presetLast30 : p === 'thisMonth' ? labels.presetThisMonth : p === 'lastMonth' ? labels.presetLastMonth : labels.presetAll}
                </button>
              ))}
            </div>
            <div className="cust-daterow" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div className="field">
                <label htmlFor="cust-f-from">{labels.from}</label>
                <input id="cust-f-from" type="date" value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, preset: '', from: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="cust-f-to">{labels.to}</label>
                <input id="cust-f-to" type="date" value={draft.to} onChange={(e) => setDraft((d) => ({ ...d, preset: '', to: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="cust-f-fromtime">{labels.time}</label>
                <input id="cust-f-fromtime" type="time" value={draft.fromTime} onChange={(e) => setDraft((d) => ({ ...d, fromTime: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="cust-f-totime">{labels.time}</label>
                <input id="cust-f-totime" type="time" value={draft.toTime} onChange={(e) => setDraft((d) => ({ ...d, toTime: e.target.value }))} />
              </div>
            </div>
            <p className="cust-hint">{labels.timeHint}</p>
          </div>

          <div className="cust-filter-actions">
            <button type="button" className="btn" onClick={clearFilters}>{labels.clear}</button>
            <button type="button" className="btn btn-primary" onClick={applyFilters}>{labels.apply}</button>
          </div>
        </div>
      ) : null}

      {selectedCount > 0 ? (
        <div className="cust-bulkbar" role="region" aria-label={fns.selected(selectedCount)}>
          <strong>{fns.selected(selectedCount)}</strong>
          {perms.archive ? (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => archive([...selected])}>
              {isDeletedView ? labels.restore : labels.archive}
            </button>
          ) : null}
          <button type="button" className="btn btn-small" onClick={() => setSelected(new Set())}>{labels.clearSelection}</button>
        </div>
      ) : null}

      <div className="cust-table-wrap">
        <table className="cust-table">
          <thead>
            <tr>
              <th style={{ inlineSize: 36 }}>
                <input type="checkbox" className="cust-check" aria-label={labels.selectAll} checked={allOnPageSelected} onChange={toggleSelectAll} />
              </th>
              {shownColumns.map((c) => (
                <th key={c.key} aria-sort={c.sort && sort.key === c.sort ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sort ? (
                    <button type="button" className="cust-sort" aria-sort={sort.key === c.sort ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} onClick={() => toggleSort(c.sort as SortKey)}>
                      {headerLabel[c.key]} <span className="cust-sort-ind" aria-hidden="true" />
                    </button>
                  ) : (
                    headerLabel[c.key]
                  )}
                </th>
              ))}
              <th>
                <span className="sr-only">{labels.actions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 ? (
              <tr>
                <td colSpan={shownColumns.length + 2} className="cust-muted">{labels.loading}</td>
              </tr>
            ) : null}
            {!loading && rows.length === 0 && !error ? (
              <tr>
                <td colSpan={shownColumns.length + 2} className="cust-muted">{labels.empty}</td>
              </tr>
            ) : null}
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <input type="checkbox" className="cust-check" aria-label={labels.selectRow} checked={selected.has(r.id)} onChange={() => toggleSelect(r.id)} />
                </td>
                {shownColumns.map((c) => (
                  <td key={c.key}>{cell(c.key, r)}</td>
                ))}
                <td>
                  <div className="cust-rowactions">
                    <Link className="btn btn-small" href={`/admin/customers/${r.id}`}>{labels.open}</Link>
                    {perms.edit && !isDeletedView ? (
                      <button type="button" className="btn btn-small" onClick={() => setFormMode({ mode: 'edit', id: r.id })}>{labels.edit}</button>
                    ) : null}
                    {perms.archive ? (
                      <button type="button" className="btn btn-small" disabled={busy} onClick={() => archive([r.id])}>
                        {isDeletedView ? labels.restore : labels.archive}
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="cust-pager">
        <span>{fns.page(page, pages, total)}</span>
        <div className="cust-pager-buttons">
          <button type="button" className="btn btn-small" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            {labels.previous}
          </button>
          <button type="button" className="btn btn-small" disabled={page >= pages || loading} onClick={() => setPage((p) => Math.min(pages, p + 1))}>
            {labels.next}
          </button>
        </div>
      </div>

      {formMode ? (
        <CustomerForm
          mode={formMode.mode}
          customerId={formMode.mode === 'edit' ? formMode.id : undefined}
          labels={labels}
          categories={categories}
          governorates={governorates}
          priceLevels={priceLevels}
          approve={perms.approve}
          onClose={() => setFormMode(null)}
          onSaved={() => {
            setFormMode(null);
            setNotice(labels.saved);
            setRefreshKey((k) => k + 1);
          }}
        />
      ) : null}

      {importOpen ? (
        <CustomerImportDialog
          labels={labels}
          locale={locale}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            setNotice(labels.saved);
            setRefreshKey((k) => k + 1);
          }}
        />
      ) : null}
    </div>
  );
}
