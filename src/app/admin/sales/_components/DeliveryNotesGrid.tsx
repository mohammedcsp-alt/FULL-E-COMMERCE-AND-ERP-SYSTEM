'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/client-api';

/** Delivery notification register: counters, search, filters, sorting, saved columns, row menus, bulk trash/restore, export. */

type Status = 'DRAFT' | 'PREPARATION' | 'COUNTING_PENDING' | 'COUNTING' | 'ISSUED' | 'CANCELLED';
type Item = {
  id: string; deliveryNoteNumber: string; status: Status; orderId: string; orderNumber: string; invoiceNumber: string | null;
  customerName: string | null; customerPhone: string; lineCount: number; salesChannel: string; issueDate: string | null; deliveryDate: string | null;
  assignee: string | null; archivedAt: string | null;
};
type ListResult = { total: number; counters: { byStatus: Record<string, number>; trash: number }; items: Item[] };

const STATUS: Record<Status, { ar: string; en: string; tone: string }> = {
  DRAFT: { ar: 'مسودة', en: 'Draft', tone: 'muted' },
  PREPARATION: { ar: 'مرحلة التجهيز', en: 'Preparation', tone: 'pink' },
  COUNTING_PENDING: { ar: 'الى مرحلة الجرد', en: 'To counting', tone: 'blue' },
  COUNTING: { ar: 'بدء الجرد', en: 'Counting', tone: 'blue' },
  ISSUED: { ar: 'صادر', en: 'Issued', tone: 'ok' },
  CANCELLED: { ar: 'ملغى', en: 'Cancelled', tone: 'muted' },
};
const TONE: Record<string, React.CSSProperties> = {
  pink: { background: '#db2777', color: '#fff' },
  blue: { background: '#2563eb', color: '#fff' },
  ok: { background: '#16a34a', color: '#fff' },
  muted: { background: 'transparent', border: '1px solid currentColor', opacity: 0.8 },
};

const COLUMNS = [
  { key: 'number', ar: 'الرقم', en: 'Number', sort: 'deliveryNoteNumber' },
  { key: 'order', ar: 'أمر البيع', en: 'Sales order', sort: 'orderNumber' },
  { key: 'invoice', ar: 'رقم الفاتورة', en: 'Invoice', sort: '' },
  { key: 'customer', ar: 'العميل', en: 'Customer', sort: 'customerName' },
  { key: 'lines', ar: 'البنود', en: 'Lines', sort: 'lineCount' },
  { key: 'issue', ar: 'الإصدار', en: 'Issued', sort: 'issueDate' },
  { key: 'delivery', ar: 'التسليم', en: 'Delivery', sort: 'deliveryDate' },
  { key: 'status', ar: 'الحالة', en: 'Status', sort: 'status' },
  { key: 'channel', ar: 'قناة البيع', en: 'Channel', sort: '' },
] as const;
type ColKey = (typeof COLUMNS)[number]['key'];
const DEFAULT_COLS: ColKey[] = COLUMNS.map((c) => c.key);
const COL_STORAGE = 'supplynest.deliveryNotes.columns.v1';
const PAGE_SIZES = [25, 50, 100];

export function DeliveryNotesGrid({ locale }: { locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [view, setView] = useState<'active' | 'trash'>('active');
  const [q, setQ] = useState('');
  const [statuses, setStatuses] = useState<Status[]>([]);
  const [channel, setChannel] = useState('');
  const [dateField, setDateField] = useState<'issue' | 'delivery'>('issue');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sort, setSort] = useState('deliveryNoteNumber');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [cols, setCols] = useState<ColKey[]>(DEFAULT_COLS);
  const [colsOpen, setColsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [data, setData] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const reqSeq = useRef(0);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COL_STORAGE) ?? 'null') as ColKey[] | null;
      if (Array.isArray(saved) && saved.length) setCols(saved.filter((c) => DEFAULT_COLS.includes(c)));
    } catch { /* ignore corrupt preference */ }
  }, []);

  const params = useMemo(() => {
    const p = new URLSearchParams({ view, q, sort, dir, page: String(page), pageSize: String(pageSize), dateField });
    if (statuses.length) p.set('status', statuses.join(','));
    if (channel) p.set('channel', channel);
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    return p.toString();
  }, [view, q, sort, dir, page, pageSize, dateField, statuses, channel, from, to]);

  async function load() {
    const seq = ++reqSeq.current;
    setLoading(true);
    const res = await api<ListResult>(`/api/v1/sales/delivery-notes?${params}`);
    if (seq !== reqSeq.current) return;
    setLoading(false);
    if (res.ok) setData(res.data);
    else setNotice({ kind: 'err', text: res.message });
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [params]);
  useEffect(() => { setSelected(new Set()); }, [params]);

  function saveCols(next: ColKey[]) {
    setCols(next);
    localStorage.setItem(COL_STORAGE, JSON.stringify(next));
  }
  function toggleSort(key: string) {
    if (!key) return;
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc');
    else { setSort(key); setDir('asc'); }
    setPage(1);
  }
  function toggleStatus(s: Status) {
    setStatuses((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
    setPage(1);
  }

  async function bulk(action: 'trash' | 'restore') {
    const ids = [...selected];
    if (!ids.length) return;
    const res = await api<{ changed: number; skipped: number }>('/api/v1/sales/delivery-notes/bulk', { method: 'POST', body: { ids, action } });
    if (!res.ok) return setNotice({ kind: 'err', text: res.message });
    setNotice({ kind: 'ok', text: L(`تم تنفيذ ${res.data.changed} إجراء${res.data.skipped ? `، وتم تخطي ${res.data.skipped} (غير مسموح لهذه الحالة)` : ''}.`, `${res.data.changed} done${res.data.skipped ? `, ${res.data.skipped} skipped (not allowed for their status)` : ''}.`) });
    setSelected(new Set());
    void load();
  }

  async function rowAction(item: Item, action: 'trash' | 'restore' | 'prepare' | 'count') {
    setMenuOpen(null);
    if (action === 'trash' || action === 'restore') {
      const res = await api<{ changed: number; skipped: number }>('/api/v1/sales/delivery-notes/bulk', { method: 'POST', body: { ids: [item.id], action } });
      if (!res.ok) return setNotice({ kind: 'err', text: res.message });
      if (res.data.skipped) return setNotice({ kind: 'err', text: L('لا يمكن نقل هذا الإشعار إلى المهملات في حالته الحالية.', 'This notification cannot be trashed in its current status.') });
    } else {
      const to = action === 'prepare' ? 'PREPARATION' : 'COUNTING';
      const res = await api(`/api/v1/sales/delivery-notes/${item.id}/transition`, { method: 'POST', body: { to } });
      if (!res.ok) return setNotice({ kind: 'err', text: res.message });
    }
    setNotice({ kind: 'ok', text: L('تم تحديث الإشعار.', 'Notification updated.') });
    void load();
  }

  async function exportSelected(format: 'pdf' | 'xlsx') {
    const ids = [...selected];
    if (!ids.length) return setNotice({ kind: 'err', text: L('حدد إشعاراً واحداً على الأقل للتصدير.', 'Select at least one notification to export.') });
    window.location.href = `/api/v1/sales/delivery-notes/export?ids=${ids.join(',')}&format=${format}&lang=${locale}`;
  }

  const allOnPage = data?.items.map((i) => i.id) ?? [];
  const allChecked = allOnPage.length > 0 && allOnPage.every((id) => selected.has(id));
  const visibleCols = COLUMNS.filter((c) => cols.includes(c.key));
  const counters = data?.counters;
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;

  return (
    <div className="qt-editor" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <div className="qt-counters">
        <button type="button" className={`btn ${view === 'active' && statuses.length === 0 ? 'btn-primary' : ''}`} onClick={() => { setView('active'); setStatuses([]); setPage(1); }}>{L('الكل', 'All')} · {Object.values(counters?.byStatus ?? {}).reduce((a, b) => a + b, 0)}</button>
        {(['DRAFT', 'PREPARATION', 'COUNTING_PENDING', 'COUNTING', 'ISSUED'] as Status[]).map((s) => (
          <button key={s} type="button" className={`btn ${statuses.length === 1 && statuses[0] === s ? 'btn-primary' : ''}`} onClick={() => { setView('active'); setStatuses([s]); setPage(1); }}>
            {L(STATUS[s].ar, STATUS[s].en)} · {counters?.byStatus[s] ?? 0}
          </button>
        ))}
        <button type="button" className={`btn ${view === 'trash' ? 'btn-primary' : ''}`} onClick={() => { setView('trash'); setStatuses([]); setPage(1); }}>{L('المهملات', 'Trash')} · {counters?.trash ?? 0}</button>
      </div>

      <div className="qt-toolbar" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={L('ابحث برقم الإشعار أو الطلب أو الفاتورة أو الهاتف', 'Search by notification, order, invoice or phone')} aria-label={L('بحث', 'Search')} style={{ flex: 1, minWidth: 240 }} />
        <button type="button" className="btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>{L('الفلاتر', 'Filters')}{statuses.length || channel || from || to ? ' •' : ''}</button>
        <div style={{ position: 'relative' }}>
          <button type="button" className="btn" aria-label={L('الأعمدة', 'Columns')} aria-expanded={colsOpen} onClick={() => setColsOpen((v) => !v)}>⋮⋮</button>
          {colsOpen && (
            <div className="qt-menu" role="menu" style={{ position: 'absolute', zIndex: 20, background: 'var(--surface, #111827)', border: '1px solid currentColor', padding: 8, minWidth: 220 }}>
              {COLUMNS.map((c) => (
                <label key={c.key} style={{ display: 'flex', gap: 6, padding: '4px 0' }}>
                  <input type="checkbox" checked={cols.includes(c.key)} onChange={(e) => saveCols(e.target.checked ? COLUMNS.map((x) => x.key).filter((k) => k === c.key || cols.includes(k)) : cols.filter((k) => k !== c.key))} />
                  {L(c.ar, c.en)}
                </label>
              ))}
              <button type="button" className="btn" onClick={() => saveCols(DEFAULT_COLS)}>{L('إعادة الضبط إلى الافتراضي', 'Reset to default')}</button>
            </div>
          )}
        </div>
        <div style={{ position: 'relative' }}>
          <button type="button" className="btn" aria-label={L('العرض', 'Views')} aria-expanded={viewsOpen} onClick={() => setViewsOpen((v) => !v)}>▾</button>
          {viewsOpen && (
            <div role="menu" style={{ position: 'absolute', zIndex: 20, background: 'var(--surface, #111827)', border: '1px solid currentColor', padding: 8, minWidth: 240, insetInlineEnd: 0 }}>
              <button type="button" className="btn" role="menuitem" onClick={() => { setView('active'); setViewsOpen(false); setPage(1); }}>{L('إشعارات التسليم النشطة', 'Active delivery notifications')}</button>
              <button type="button" className="btn" role="menuitem" onClick={() => { setView('trash'); setViewsOpen(false); setPage(1); }}>{L('إشعارات التسليم في المهملات', 'Delivery notifications in trash')}</button>
              <button type="button" className="btn" role="menuitem" onClick={() => { void exportSelected('xlsx'); setViewsOpen(false); }}>{L('تصدير Excel للمحدد', 'Export selected to Excel')}</button>
              <button type="button" className="btn" role="menuitem" onClick={() => { void exportSelected('pdf'); setViewsOpen(false); }}>{L('تصدير PDF للمحدد', 'Export selected to PDF')}</button>
            </div>
          )}
        </div>
        <Link className="btn btn-primary" href="/admin/sales/delivery-notes/new" aria-label={L('إشعار تسليم جديد', 'New delivery notification')}>+</Link>
      </div>

      {filtersOpen && (
        <div className="qt-panel" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', padding: 12, border: '1px solid currentColor', borderRadius: 8 }}>
          <fieldset style={{ border: 0, padding: 0 }}>
            <legend>{L('الحالة', 'Status')}</legend>
            {(Object.keys(STATUS) as Status[]).map((s) => (
              <label key={s} style={{ display: 'block' }}><input type="checkbox" checked={statuses.includes(s)} onChange={() => toggleStatus(s)} /> {L(STATUS[s].ar, STATUS[s].en)}</label>
            ))}
          </fieldset>
          <label className="qt-field">{L('قناة البيع', 'Sales channel')}
            <select value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1); }}>
              <option value="">{L('الكل', 'All')}</option>
              <option value="WHOLESALE">{L('جملة', 'Wholesale')}</option>
              <option value="RETAIL">{L('مفرق', 'Retail')}</option>
            </select>
          </label>
          <label className="qt-field">{L('نطاق التاريخ حسب', 'Date range by')}
            <select value={dateField} onChange={(e) => { setDateField(e.target.value as 'issue' | 'delivery'); setPage(1); }}>
              <option value="issue">{L('تاريخ الإصدار', 'Issue date')}</option>
              <option value="delivery">{L('تاريخ التسليم', 'Delivery date')}</option>
            </select>
          </label>
          <label className="qt-field">{L('من', 'From')}<input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></label>
          <label className="qt-field">{L('إلى', 'To')}<input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
            <button type="button" className="btn" onClick={() => { setStatuses([]); setChannel(''); setFrom(''); setTo(''); setQ(''); setPage(1); }}>{L('إعادة تعيين الكل', 'Reset all')}</button>
            <button type="button" className="btn" onClick={() => setFiltersOpen(false)}>{L('إغلاق', 'Close')}</button>
          </div>
        </div>
      )}

      {notice && <div role={notice.kind === 'err' ? 'alert' : 'status'} className={notice.kind === 'err' ? 'qt-banner qt-danger' : 'qt-banner'}>{notice.text}</div>}

      {selected.size > 0 && (
        <div className="qt-toolbar" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <strong>{L(`محدد: ${selected.size}`, `Selected: ${selected.size}`)}</strong>
          <button type="button" className="btn" onClick={() => void exportSelected('pdf')}>PDF</button>
          <button type="button" className="btn" onClick={() => void exportSelected('xlsx')}>Excel</button>
          {view === 'active' ? <button type="button" className="btn" onClick={() => void bulk('trash')}>{L('نقل إلى المهملات', 'Move to trash')}</button> : <button type="button" className="btn" onClick={() => void bulk('restore')}>{L('استرجاع', 'Restore')}</button>}
          <button type="button" className="btn" onClick={() => setSelected(new Set())}>{L('إلغاء التحديد', 'Clear selection')}</button>
        </div>
      )}

      <div className="qt-table-wrap" style={{ overflow: 'auto' }}>
        <table className="qt-table">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label={L('تحديد الكل', 'Select all')} checked={allChecked} onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...allOnPage]) : new Set([...selected].filter((id) => !allOnPage.includes(id))))} /></th>
              {visibleCols.map((c) => (
                <th key={c.key} className={c.key === 'lines' ? 'num' : ''}>
                  {c.sort ? <button type="button" className="btn" style={{ background: 'none', border: 0, padding: 0 }} onClick={() => toggleSort(c.sort)} aria-sort={sort === c.sort ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>{L(c.ar, c.en)}{sort === c.sort ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}</button> : L(c.ar, c.en)}
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {!data && <tr><td colSpan={visibleCols.length + 2} className="muted">{loading ? L('جارٍ التحميل…', 'Loading…') : ''}</td></tr>}
            {data && data.items.length === 0 && <tr><td colSpan={visibleCols.length + 2} className="muted">{L('لا توجد إشعارات تسليم مطابقة.', 'No matching delivery notifications.')}</td></tr>}
            {data?.items.map((it) => (
              <tr key={it.id}>
                <td><input type="checkbox" aria-label={L('تحديد', 'Select')} checked={selected.has(it.id)} onChange={(e) => setSelected((cur) => { const n = new Set(cur); if (e.target.checked) n.add(it.id); else n.delete(it.id); return n; })} /></td>
                {visibleCols.map((c) => <Cell key={c.key} col={c.key} it={it} L={L} />)}
                <td style={{ position: 'relative' }}>
                  <button type="button" className="btn" aria-label={L('إجراءات', 'Actions')} aria-expanded={menuOpen === it.id} onClick={() => setMenuOpen(menuOpen === it.id ? null : it.id)}>⋯</button>
                  {menuOpen === it.id && (
                    <div role="menu" style={{ position: 'absolute', zIndex: 30, insetInlineEnd: 0, background: 'var(--surface, #111827)', border: '1px solid currentColor', padding: 6, minWidth: 220 }}>
                      <Link className="btn" role="menuitem" href={`/admin/sales/delivery-notes/${it.id}`}>{L('عرض', 'View')}</Link>
                      {it.status === 'DRAFT' && <Link className="btn" role="menuitem" href={`/admin/sales/delivery-notes/${it.id}/edit`}>{L('تعديل', 'Edit')}</Link>}
                      <a className="btn" role="menuitem" href={`/admin/sales/delivery-notes/${it.id}/print?lang=${locale}`} target="_blank" rel="noreferrer">{L('طباعة قائمة التجهيز', 'Print preparation list')}</a>
                      <div className="qt-sub" style={{ padding: '4px 0' }}>{L('سير العمل', 'Workflow')}</div>
                      {it.status === 'DRAFT' && <button type="button" className="btn" role="menuitem" onClick={() => void rowAction(it, 'prepare')}>{L('مرحلة التجهيز', 'Preparation stage')}</button>}
                      {it.status === 'COUNTING_PENDING' && <button type="button" className="btn" role="menuitem" onClick={() => void rowAction(it, 'count')}>{L('بدء الجرد', 'Start counting')}</button>}
                      {it.archivedAt
                        ? <button type="button" className="btn" role="menuitem" onClick={() => void rowAction(it, 'restore')}>{L('استرجاع', 'Restore')}</button>
                        : (['DRAFT', 'PREPARATION', 'COUNTING_PENDING', 'COUNTING'] as Status[]).includes(it.status) && <button type="button" className="btn" role="menuitem" style={{ color: '#f87171' }} onClick={() => void rowAction(it, 'trash')}>{L('نقل إلى المهملات', 'Move to trash')}</button>}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="qt-filter-actions" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <span>{L(`الصفحة ${page} من ${pages} · ${data?.total ?? 0} سجل`, `Page ${page} of ${pages} · ${data?.total ?? 0} records`)}</span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <select aria-label={L('حجم الصفحة', 'Page size')} value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>{L('السابق', 'Previous')}</button>
          <button type="button" className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>{L('التالي', 'Next')}</button>
        </div>
      </div>
    </div>
  );
}

function Cell({ col, it, L }: { col: ColKey; it: Item; L: (a: string, b: string) => string }) {
  const st = STATUS[it.status];
  switch (col) {
    case 'number': return <td><Link href={`/admin/sales/delivery-notes/${it.id}`} dir="ltr">{it.deliveryNoteNumber}</Link></td>;
    case 'order': return <td dir="ltr">{it.orderNumber}</td>;
    case 'invoice': return <td dir="ltr">{it.invoiceNumber ?? '—'}</td>;
    case 'customer': return <td>{it.customerName ?? '—'}<div className="qt-sub" dir="ltr">{it.customerPhone}</div></td>;
    case 'lines': return <td className="num">{it.lineCount}</td>;
    case 'issue': return <td>{it.issueDate ? it.issueDate.slice(0, 10) : '—'}</td>;
    case 'delivery': return <td>{it.deliveryDate ? it.deliveryDate.slice(0, 10) : '—'}</td>;
    case 'status': return <td><span style={{ ...TONE[st.tone], borderRadius: 6, padding: '2px 8px', fontSize: 12 }}>{L(st.ar, st.en)}</span>{it.assignee && <div className="qt-sub" dir="ltr">{it.assignee}</div>}</td>;
    case 'channel': return <td>{it.salesChannel === 'RETAIL' ? L('مفرق', 'Retail') : L('جملة', 'Wholesale')}</td>;
    default: return <td />;
  }
}

export { STATUS as DELIVERY_STATUS_LABELS };
