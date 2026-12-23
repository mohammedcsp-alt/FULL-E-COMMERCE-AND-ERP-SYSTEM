'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client-api';

/** Create or edit a delivery notification draft. Saving never moves stock or creates invoices or money entries. */

export type RemainingLine = { orderItemId: string; skuId: string; sku: string; title: string; orderedQty: number; remainingQty: number; reservedQty: number };
export type OrderHeader = { id: string; orderNumber: string; eligible: boolean; salesChannel: string; customerName: string | null; customerPhone: string; invoiceNumber: string | null };
type LineState = { include: boolean; requestedQty: number; lineNote: string };
type Found = { id: string; orderNumber: string; customerName: string | null; customerPhone: string; openLines: number; openUnits: number };

export function DeliveryNoteDraftForm({ locale, mode, id, order, remaining, initialQty, initialDeliveryDate, initialNote }: {
  locale: 'ar' | 'en';
  mode: 'create' | 'edit';
  id?: string;
  order: OrderHeader | null;
  remaining: RemainingLine[];
  initialQty?: Record<string, { requestedQty: number; lineNote: string | null }>;
  initialDeliveryDate?: string | null;
  initialNote?: string | null;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [lines, setLines] = useState<Record<string, LineState>>(() => {
    const out: Record<string, LineState> = {};
    for (const r of remaining) {
      const init = initialQty?.[r.orderItemId];
      out[r.orderItemId] = init
        ? { include: true, requestedQty: init.requestedQty, lineNote: init.lineNote ?? '' }
        : { include: mode === 'create' && r.remainingQty > 0, requestedQty: r.remainingQty, lineNote: '' };
    }
    return out;
  });
  const [deliveryDate, setDeliveryDate] = useState(initialDeliveryDate ?? '');
  const [note, setNote] = useState(initialNote ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickQ, setPickQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);

  useEffect(() => {
    if (order || pickQ.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(async () => {
      const res = await api<Found[]>(`/api/v1/sales/delivery-notes/eligible-orders?q=${encodeURIComponent(pickQ.trim())}`);
      setFound(res.ok ? res.data : []);
    }, 250);
    return () => clearTimeout(t);
  }, [pickQ, order]);

  function setLine(itemId: string, patch: Partial<LineState>) {
    setLines((cur) => ({ ...cur, [itemId]: { ...cur[itemId], ...patch } }));
  }

  function payload() {
    const chosen = remaining.filter((r) => lines[r.orderItemId]?.include);
    return {
      lines: chosen.map((r) => ({ orderItemId: r.orderItemId, requestedQty: Number(lines[r.orderItemId].requestedQty), lineNote: lines[r.orderItemId].lineNote.trim() || null })),
      deliveryDate: deliveryDate || null,
      generalNote: note.trim() || null,
      warehouseCode: 'MAIN',
    };
  }

  function localCheck(): string | null {
    const chosen = remaining.filter((r) => lines[r.orderItemId]?.include);
    if (chosen.length === 0) return L('أضف منتجاً واحداً على الأقل.', 'Add at least one product.');
    for (const r of chosen) {
      const q = Number(lines[r.orderItemId].requestedQty);
      if (!Number.isInteger(q) || q < 1) return L(`الكمية غير صحيحة للمنتج ${r.sku}.`, `Invalid quantity for ${r.sku}.`);
      if (q > r.remainingQty) return L(`المتبقي للتسليم من ${r.sku} هو ${r.remainingQty} فقط.`, `Only ${r.remainingQty} of ${r.sku} remain to deliver.`);
    }
    return null;
  }

  async function save(thenPrepare: boolean) {
    setError(null);
    const problem = localCheck();
    if (problem) return setError(problem);
    setBusy(true);
    try {
      let noteId = id;
      if (mode === 'create') {
        const res = await api<{ id: string }>('/api/v1/sales/delivery-notes', { method: 'POST', body: { orderId: order!.id, ...payload() } });
        if (!res.ok) return setError(res.message);
        noteId = res.data.id;
      } else {
        const res = await api(`/api/v1/sales/delivery-notes/${id}`, { method: 'PUT', body: payload() });
        if (!res.ok) return setError(res.message);
      }
      if (thenPrepare) {
        const res = await api(`/api/v1/sales/delivery-notes/${noteId}/transition`, { method: 'POST', body: { to: 'PREPARATION' } });
        if (!res.ok) { router.push(`/admin/sales/delivery-notes/${noteId}`); return setError(res.message); }
      }
      router.push(`/admin/sales/delivery-notes/${noteId}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (!order) {
    return (
      <div className="qt-editor" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
        <label className="qt-field">{L('أمر البيع', 'Sales order')}
          <input value={pickQ} onChange={(e) => setPickQ(e.target.value)} placeholder={L('ابحث برقم الطلب أو هاتف العميل', 'Search by order number or customer phone')} />
        </label>
        <p className="qt-sub">{L('تظهر الطلبات الصادرة التي لديها كميات متبقية للتسليم فقط.', 'Only issued sales orders with quantity still to deliver are listed.')}</p>
        <table className="qt-table">
          <thead><tr><th>{L('أمر البيع', 'Sales order')}</th><th>{L('العميل', 'Customer')}</th><th className="num">{L('البنود المتبقية', 'Open lines')}</th><th className="num">{L('الوحدات المتبقية', 'Open units')}</th><th /></tr></thead>
          <tbody>
            {found.length === 0 && <tr><td colSpan={5} className="muted">{L('لا توجد نتائج.', 'No results.')}</td></tr>}
            {found.map((f) => (
              <tr key={f.id}>
                <td dir="ltr">{f.orderNumber}</td>
                <td>{f.customerName ?? '—'} <span dir="ltr">{f.customerPhone}</span></td>
                <td className="num">{f.openLines}</td>
                <td className="num">{f.openUnits}</td>
                <td><button type="button" className="btn btn-primary" onClick={() => router.push(`/admin/sales/delivery-notes/new?orderId=${f.id}`)}>{L('اختيار', 'Choose')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const included = remaining.filter((r) => lines[r.orderItemId]?.include).length;
  return (
    <div className="qt-editor" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <div className="qt-info-card" style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <div><div className="qt-sub">{L('أمر البيع', 'Sales order')}</div><strong dir="ltr">{order.orderNumber}</strong></div>
        <div><div className="qt-sub">{L('العميل', 'Customer')}</div>{order.customerName ?? '—'} <span dir="ltr">{order.customerPhone}</span></div>
        <div><div className="qt-sub">{L('قناة البيع', 'Sales channel')}</div>{order.salesChannel === 'RETAIL' ? L('مفرق', 'Retail') : L('جملة', 'Wholesale')}</div>
        <div><div className="qt-sub">{L('الفرع / المخزن', 'Branch / warehouse')}</div>{L('المخزن الرئيسي', 'Main warehouse')}</div>
        <div><div className="qt-sub">{L('الفاتورة', 'Invoice')}</div><span dir="ltr">{order.invoiceNumber ?? L('لم تصدر بعد', 'Not issued yet')}</span></div>
      </div>
      {!order.eligible && <div className="qt-banner qt-danger">{L('لا يمكن إصدار إشعار تسليم لهذا الطلب في حالته الحالية.', 'A delivery notification cannot be created for this order in its current state.')}</div>}

      <div className="qt-section-title"><strong>{L('المنتجات', 'Products')}</strong></div>
      {remaining.length === 0 && <div className="qt-info">{L('لا توجد بنود متاحة من أمر البيع.', 'No lines available from this sales order.')}</div>}
      <div className="qt-table-wrap" style={{ overflow: 'auto' }}>
        <table className="qt-table">
          <thead>
            <tr>
              <th>{L('تضمين', 'Include')}</th><th>#</th><th>{L('المنتج', 'Product')}</th><th>SKU</th>
              <th className="num">{L('المطلوب بالطلب', 'Ordered')}</th><th className="num">{L('المتبقي للتسليم', 'Remaining')}</th>
              <th className="num">{L('المحجوز', 'Reserved')}</th><th className="num">{L('كمية الإشعار', 'Requested')}</th><th>{L('ملاحظة', 'Note')}</th>
            </tr>
          </thead>
          <tbody>
            {remaining.map((r, i) => {
              const st = lines[r.orderItemId];
              const short = st.include && r.reservedQty < Number(st.requestedQty);
              return (
                <tr key={r.orderItemId} style={r.remainingQty === 0 ? { opacity: 0.5 } : undefined}>
                  <td><input type="checkbox" aria-label={`${L('تضمين', 'Include')} ${r.sku}`} checked={st.include} disabled={r.remainingQty === 0} onChange={(e) => setLine(r.orderItemId, { include: e.target.checked })} /></td>
                  <td>{i + 1}</td>
                  <td>{r.title}</td>
                  <td dir="ltr">{r.sku}</td>
                  <td className="num">{r.orderedQty}</td>
                  <td className="num">{r.remainingQty}</td>
                  <td className={`num ${short ? 'qt-warn' : ''}`}>{r.reservedQty}</td>
                  <td className="num">
                    <input type="number" min={1} max={r.remainingQty} value={st.requestedQty} disabled={!st.include} aria-label={`${L('كمية', 'Qty')} ${r.sku}`} style={{ width: 90 }}
                      onChange={(e) => setLine(r.orderItemId, { requestedQty: Math.floor(Number(e.target.value) || 0) })} />
                  </td>
                  <td><input value={st.lineNote} maxLength={300} disabled={!st.include} aria-label={`${L('ملاحظة', 'Note')} ${r.sku}`} onChange={(e) => setLine(r.orderItemId, { lineNote: e.target.value })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="qt-sub">{L(`البنود المضمّنة: ${included}. الكمية المحجوزة تحدد الحد الأقصى للتجهيز لاحقاً.`, `Lines included: ${included}. Reserved quantity limits preparation later.`)}</p>

      <div className="qt-grid-2" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label className="qt-field">{L('تاريخ التسليم', 'Delivery date')}<input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} /></label>
        <label className="qt-field">{L('تعليمات ومستلم', 'Delivery instructions')}<textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
      {error && <div role="alert" className="qt-banner qt-danger">{error}</div>}

      <div className="qt-filter-actions" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={busy} onClick={() => router.push(mode === 'edit' ? `/admin/sales/delivery-notes/${id}` : '/admin/sales/delivery-notes')}>{L('إلغاء', 'Cancel')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => { setLines(() => { const out: Record<string, LineState> = {}; for (const r of remaining) out[r.orderItemId] = { include: r.remainingQty > 0, requestedQty: r.remainingQty, lineNote: '' }; return out; }); setDeliveryDate(initialDeliveryDate ?? ''); setNote(initialNote ?? ''); setError(null); }}>{L('إعادة ضبط', 'Reset')}</button>
        <button type="button" className="btn" disabled={busy || !order.eligible} onClick={() => void save(false)}>{mode === 'edit' ? L('حفظ التعديلات', 'Save changes') : L('إنشاء إشعار تسليم', 'Create delivery notification')}</button>
        <button type="button" className="btn btn-primary" disabled={busy || !order.eligible} onClick={() => void save(true)}>{L('مرحلة التجهيز', 'Preparation stage')} →</button>
      </div>
    </div>
  );
}
