'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client-api';

export type DraftLine = { skuId: string; sku: string; title: string; qty: number; unitPrice: string | null; note: string | null; available: number | null };
export type DraftInitial = {
  id: string | null;
  customerId: string;
  salesChannel: string;
  issueDate: string;
  deliveryDate: string | null;
  shippingRequested: boolean;
  generalNote: string | null;
  lines: DraftLine[];
};
type Found = { id: string; sku: string; barcode: string | null; nameAr: string; nameEn: string; unitPrice: string | null; available: number | null };

const fmt = (v: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(v);

/** Draft editor for a sales order. Saving never reserves stock; issuing re-prices and reserves in one transaction on the server. */
export function SalesOrderDraftForm({ locale, customers, channels, initial }: {
  locale: 'ar' | 'en';
  customers: Array<{ id: string; label: string }>;
  channels: Array<{ code: string; ar: string; en: string }>;
  initial: DraftInitial;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [customerId, setCustomerId] = useState(initial.customerId);
  const [salesChannel, setSalesChannel] = useState(initial.salesChannel);
  const [issueDate, setIssueDate] = useState(initial.issueDate);
  const [deliveryDate, setDeliveryDate] = useState(initial.deliveryDate ?? '');
  const [shipping, setShipping] = useState(initial.shippingRequested);
  const [note, setNote] = useState(initial.generalNote ?? '');
  const [lines, setLines] = useState<DraftLine[]>(initial.lines);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const total = lines.reduce((acc, l) => acc + (l.unitPrice ? Number(l.unitPrice) * l.qty : 0), 0);

  function changeCustomer(id: string) {
    if (id !== customerId && lines.length > 0) {
      setLines([]);
      setNotice(L('تم تفريغ البنود لأن تسعير العميل مختلف. أضف المنتجات من جديد.', 'Lines were cleared because customer pricing differs. Add the products again.'));
    }
    setCustomerId(id);
  }

  function payload() {
    return {
      customerId,
      salesChannel,
      issueDate: issueDate || null,
      deliveryDate: deliveryDate || null,
      shippingRequested: shipping,
      generalNote: note.trim() || null,
      lines: lines.map((l) => ({ skuId: l.skuId, qty: l.qty, note: l.note })),
    };
  }

  async function save(issue: boolean) {
    setError(null);
    setNotice(null);
    if (!customerId) return setError(L('اختر العميل أولاً.', 'Choose a customer first.'));
    if (!salesChannel) return setError(L('اختر قناة البيع.', 'Choose a sales channel.'));
    if (lines.length === 0) return setError(L('أضف منتجاً واحداً على الأقل.', 'Add at least one product.'));
    setBusy(true);
    let id = initial.id;
    const res = id
      ? await api<{ id: string }>(`/api/v1/sales/orders/${id}`, { method: 'PUT', body: payload() })
      : await api<{ id: string }>('/api/v1/sales/orders', { method: 'POST', body: payload() });
    if (!res.ok) {
      setBusy(false);
      return setError(res.message);
    }
    id = res.data.id;
    if (issue) {
      const issued = await api(`/api/v1/sales/orders/${id}/issue`, { method: 'POST' });
      setBusy(false);
      if (!issued.ok) {
        setError(issued.message);
        router.push(`/admin/sales/orders/${id}`);
        return;
      }
    } else {
      setBusy(false);
    }
    router.push(`/admin/sales/orders/${id}`);
  }

  function addLine(f: Found, qty: number) {
    if (lines.some((l) => l.skuId === f.id)) return;
    setLines((cur) => [...cur, { skuId: f.id, sku: f.sku, title: locale === 'ar' ? f.nameAr : f.nameEn || f.nameAr, qty, unitPrice: f.unitPrice, note: null, available: f.available }]);
  }

  return (
    <div className="qt-editor">
      <div className="qt-editor-main">
        {error && <div role="alert" className="adm-empty">{error}</div>}
        {notice && <div role="status" className="qt-banner">{notice}</div>}
        <div className="qt-form-grid">
          <label className="qt-field">{L('الفرع', 'Branch')} *
            <input value={L('الرئيسي (مؤقت)', 'Main (temporary)')} readOnly />
          </label>
          <label className="qt-field">{L('العملة', 'Currency')}
            <input value="IQD" readOnly />
          </label>
          <label className="qt-field">{L('العميل', 'Customer')} *
            <select value={customerId} onChange={(e) => changeCustomer(e.target.value)}>
              <option value="">{L('ابحث واختر العميل', 'Search and choose a customer')}</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
          <label className="qt-field">{L('قناة البيع', 'Sales channel')} *
            <select value={salesChannel} onChange={(e) => setSalesChannel(e.target.value)}>
              <option value="">{L('اختر قناة البيع', 'Choose a sales channel')}</option>
              {channels.map((c) => <option key={c.code} value={c.code}>{locale === 'ar' ? c.ar : c.en}</option>)}
            </select>
          </label>
          <label className="qt-field">{L('تاريخ الإصدار', 'Issue date')}
            <input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </label>
          <label className="qt-field">{L('تاريخ التسليم', 'Delivery date')}
            <input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
          </label>
        </div>

        <div className="qt-section-title">
          <strong>{L('المنتجات', 'Products')}</strong>
          <button type="button" className="btn" disabled={!customerId || !salesChannel} onClick={() => setPickerOpen(true)}>
            {L('إضافة عنصر', 'Add item')}
          </button>
        </div>
        {(!customerId || !salesChannel) && <p className="qt-sub">{L('اختر العميل وقناة البيع أولاً لإضافة المنتجات.', 'Choose the customer and sales channel first to add products.')}</p>}
        <div className="qt-tablewrap">
          <table className="qt-table">
            <thead>
              <tr>
                <th>#</th><th>{L('المنتج', 'Product')}</th><th className="num">{L('السعر', 'Price')}</th><th className="num">{L('الكمية', 'Qty')}</th>
                <th>{L('ملاحظة', 'Note')}</th><th className="num">{L('إجمالي السطر', 'Line total')}</th><th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={7} className="muted">{L('لم تُضف منتجات بعد.', 'No products added yet.')}</td></tr>}
              {lines.map((l, idx) => (
                <tr key={l.skuId}>
                  <td>{idx + 1}</td>
                  <td>
                    <div>{l.title}</div>
                    <div className="qt-sub" dir="ltr">{l.sku}{l.available !== null && <> · {L('المتوفر', 'Available')}: <span className={l.available < l.qty ? 'qt-warn' : ''}>{l.available}</span></>}</div>
                  </td>
                  <td className="num">{l.unitPrice ? fmt(Number(l.unitPrice)) : '—'}</td>
                  <td className="num">
                    <input type="number" min={1} max={100000} value={l.qty} aria-label={L('الكمية', 'Qty')} style={{ width: 84 }}
                      onChange={(e) => setLines((cur) => cur.map((x) => (x.skuId === l.skuId ? { ...x, qty: Math.max(1, Math.floor(Number(e.target.value) || 1)) } : x)))} />
                  </td>
                  <td>
                    <input value={l.note ?? ''} maxLength={300} aria-label={L('ملاحظة', 'Note')} onChange={(e) => setLines((cur) => cur.map((x) => (x.skuId === l.skuId ? { ...x, note: e.target.value } : x)))} />
                  </td>
                  <td className="num">{l.unitPrice ? fmt(Number(l.unitPrice) * l.qty) : '—'}</td>
                  <td>
                    <button type="button" className="btn" aria-label={`${L('حذف', 'Remove')} ${l.sku}`} onClick={() => setLines((cur) => cur.filter((x) => x.skuId !== l.skuId))}>×</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="qt-total">
          <label><input type="checkbox" checked={shipping} onChange={(e) => setShipping(e.target.checked)} /> {L('إضافة الشحن', 'Add shipping')}</label>
          <strong>{L('الإجمالي الكلي', 'Grand total')}: {fmt(total)} IQD</strong>
        </div>
        <label className="qt-field">{L('ملاحظة عامة', 'General note')}
          <textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>

        <div className="qt-filter-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => router.push('/admin/sales/orders')}>{L('إلغاء', 'Cancel')}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => save(false)}>{L('حفظ كمسودة', 'Save as draft')}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => save(true)}>{L('إصدار أمر البيع', 'Issue sales order')}</button>
        </div>
      </div>

      {pickerOpen && (
        <ProductPicker
          locale={locale}
          customerId={customerId}
          alreadyAdded={new Set(lines.map((l) => l.skuId))}
          onAdd={addLine}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}

function ProductPicker({ locale, customerId, alreadyAdded, onAdd, onClose }: {
  locale: 'ar' | 'en';
  customerId: string;
  alreadyAdded: Set<string>;
  onAdd: (f: Found, qty: number) => void;
  onClose: () => void;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<'all' | 'name' | 'sku' | 'barcode'>('all');
  const [stock, setStock] = useState<'all' | 'available' | 'out'>('all');
  const [results, setResults] = useState<Found[]>([]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [added, setAdded] = useState(0);
  const [searching, setSearching] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function search(nextMode = mode, nextStock = stock) {
    setErr(null);
    if (q.trim().length < 2) {
      setResults([]);
      return;
    }
    setSearching(true);
    const res = await api<Found[]>(`/api/v1/sales/orders/lookup?customerId=${customerId}&q=${encodeURIComponent(q.trim())}&mode=${nextMode}&stock=${nextStock}`);
    setSearching(false);
    if (!res.ok) return setErr(res.message);
    setResults(res.data);
  }

  const chip = (active: boolean) => `qt-chip${active ? ' is-on' : ''}`;
  return (
    <div className="qt-modal-backdrop" role="presentation">
      <div className="qt-modal" role="dialog" aria-modal="true" aria-label={L('بحث: المنتج', 'Search: product')}>
        <div className="qt-modal-head">
          <strong>{L('بحث: المنتج', 'Search: product')}</strong>
          <button type="button" className="btn" aria-label={L('إغلاق', 'Close')} onClick={onClose}>×</button>
        </div>
        <form className="qt-product-search" onSubmit={(e) => { e.preventDefault(); void search(); }}>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L('ابحث في المنتجات', 'Search products')} aria-label={L('بحث', 'Search')} autoFocus />
          <button type="submit" className="btn btn-primary">{searching ? '…' : L('بحث', 'Search')}</button>
        </form>
        <div className="qt-filters-row">
          {(['all', 'name', 'sku', 'barcode'] as const).map((m) => (
            <button key={m} type="button" className={chip(mode === m)} onClick={() => { setMode(m); void search(m, stock); }}>
              {({ all: L('الكل', 'All'), name: L('الاسم', 'Name'), sku: L('رمز المنتج', 'SKU'), barcode: L('الباركود', 'Barcode') })[m]}
            </button>
          ))}
          {(['all', 'available', 'out'] as const).map((s) => (
            <button key={s} type="button" className={chip(stock === s)} onClick={() => { setStock(s); void search(mode, s); }}>
              {({ all: L('الكل', 'All'), available: L('متوفر', 'In stock'), out: L('نفد المخزون', 'Out of stock') })[s]}
            </button>
          ))}
        </div>
        {err && <div role="alert" className="adm-empty">{err}</div>}
        <div className="qt-tablewrap">
          <table className="qt-table">
            <thead><tr><th>{L('المنتج', 'Product')}</th><th>{L('الرمز / الباركود', 'SKU / barcode')}</th><th className="num">{L('سعر البيع', 'Price')}</th><th className="num">{L('التوفر', 'Available')}</th><th className="num">{L('الكمية', 'Qty')}</th><th /></tr></thead>
            <tbody>
              {results.length === 0 && <tr><td colSpan={6} className="muted">{L('ابدأ البحث بحرفين على الأقل.', 'Start searching with at least two characters.')}</td></tr>}
              {results.map((f) => (
                <tr key={f.id}>
                  <td>{locale === 'ar' ? f.nameAr : f.nameEn || f.nameAr}</td>
                  <td dir="ltr">{f.sku}{f.barcode ? ` · ${f.barcode}` : ''}</td>
                  <td className="num">{f.unitPrice ? fmt(Number(f.unitPrice)) : L('بلا سعر', 'No price')}</td>
                  <td className={`num${f.available === 0 ? ' qt-warn' : ''}`}>{f.available ?? '—'}</td>
                  <td className="num"><input type="number" min={1} value={qty[f.id] ?? 1} aria-label={L('الكمية', 'Qty')} style={{ width: 72 }} onChange={(e) => setQty({ ...qty, [f.id]: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} /></td>
                  <td>
                    <button type="button" className="btn" disabled={alreadyAdded.has(f.id) || !f.unitPrice} onClick={() => { onAdd(f, qty[f.id] ?? 1); setAdded((n) => n + 1); }}>
                      {alreadyAdded.has(f.id) ? L('مضاف', 'Added') : '+'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="qt-modal-foot">
          <span>{L('أُضيف', 'Added')}: {added} {L('عنصر', 'item(s)')}</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>{L('تم', 'Done')}</button>
        </div>
      </div>
    </div>
  );
}
