'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Found = { id: string; sku: string; nameAr: string; nameEn: string; unitPrice: string | null };
type Line = { skuId: string; sku: string; title: string; qty: number; unitPrice: string | null };
type Initial = { id?: string; customerId: string; validityDays: number; notes: string | null; terms: string | null; items: Line[] };

/** Create a quotation, or edit a DRAFT. Prices shown are the customer's current tier; the server re-prices on save. */
export function QuotationEditor({ initial, locale }: { initial: Initial; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [lines, setLines] = useState<Line[]>(initial.items);
  const [validityDays, setValidityDays] = useState(initial.validityDays);
  const [notes, setNotes] = useState(initial.notes ?? '');
  const [terms, setTerms] = useState(initial.terms ?? '');
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (q.trim().length < 2) {
      setFound([]);
      return;
    }
    const t = setTimeout(async () => {
      const res = await api<Found[]>(`/api/v1/sales/quotations/lookup?customerId=${initial.customerId}&q=${encodeURIComponent(q)}`);
      if (res.ok) setFound(res.data);
    }, 250);
    return () => clearTimeout(t);
  }, [q, initial.customerId]);

  function add(f: Found) {
    if (lines.some((l) => l.skuId === f.id)) return;
    setLines([...lines, { skuId: f.id, sku: f.sku, title: locale === 'ar' ? f.nameAr : f.nameEn || f.nameAr, qty: 1, unitPrice: f.unitPrice }]);
    setQ('');
    setFound([]);
  }

  const subtotal = lines.reduce((acc, l) => acc + Number(l.unitPrice ?? 0) * l.qty, 0);

  async function save() {
    setBusy(true);
    setMsg(null);
    const body = { items: lines.map((l) => ({ skuId: l.skuId, qty: l.qty })), validityDays, notes: notes || null, terms: terms || null };
    const res = initial.id
      ? await api<{ id: string }>(`/api/v1/sales/quotations/${initial.id}`, { method: 'PUT', body })
      : await api<{ id: string }>('/api/v1/sales/quotations', { method: 'POST', body: { ...body, customerId: initial.customerId }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    if (!initial.id) return router.push(`/admin/sales/quotations/${res.data.id}`);
    setMsg({ tone: 'ok', text: L('تم حفظ المسودة.', 'Draft saved.') });
    router.refresh();
  }

  return (
    <div className="adm-filters" aria-label={L('محرر عرض السعر', 'Quotation editor')}>
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor="qt-search">{L('ابحث عن منتج (الرمز أو الاسم)', 'Find a product (SKU or name)')}</label>
        <input id="qt-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={60} />
        {found.length > 0 && (
          <ul className="field-help" style={{ listStyle: 'none', padding: 0 }}>
            {found.map((f) => (
              <li key={f.id}>
                <button type="button" className="btn btn-small" onClick={() => add(f)}>
                  {f.sku} · {locale === 'ar' ? f.nameAr : f.nameEn} · {f.unitPrice ? `${Number(f.unitPrice).toLocaleString('en-US')} IQD` : L('بلا سعر', 'no price')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="table-wrap adm-table" style={{ gridColumn: '1 / -1' }}>
        <table>
          <thead>
            <tr>
              <th>{L('الرمز', 'SKU')}</th>
              <th>{L('الصنف', 'Item')}</th>
              <th className="num">{L('الكمية', 'Qty')}</th>
              <th className="num">{L('سعر الوحدة', 'Unit price')}</th>
              <th className="num">{L('الإجمالي', 'Line total')}</th>
              <th><span className="sr-only">{L('حذف', 'Remove')}</span></th>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">{L('لم تُضف أي منتجات بعد.', 'No products added yet.')}</td>
              </tr>
            )}
            {lines.map((l, idx) => (
              <tr key={l.skuId}>
                <td className="code">{l.sku}</td>
                <td>{l.title}</td>
                <td className="num">
                  <input aria-label={`${L('الكمية', 'Qty')} ${l.sku}`} type="number" min={1} value={l.qty} dir="ltr" onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))} />
                </td>
                <td className="num">{l.unitPrice ? Number(l.unitPrice).toLocaleString('en-US') : '—'}</td>
                <td className="num">{l.unitPrice ? (Number(l.unitPrice) * l.qty).toLocaleString('en-US') : '—'}</td>
                <td><button type="button" className="btn btn-small" onClick={() => setLines(lines.filter((_, i) => i !== idx))}>{L('حذف', 'Remove')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="field">
        <label htmlFor="qt-validity">{L('مدة الصلاحية (أيام)', 'Validity (days)')}</label>
        <input id="qt-validity" type="number" min={1} max={90} value={validityDays} onChange={(e) => setValidityDays(Math.min(90, Math.max(1, Number(e.target.value) || 7)))} dir="ltr" />
        <div className="field-help">{L('الافتراضي 7 أيام تبدأ عند الإرسال.', 'Default 7 days, counted from sending.')}</div>
      </div>
      <div className="field"><span>{L('الإجمالي التقديري', 'Estimated subtotal')}</span><strong dir="ltr">{subtotal.toLocaleString('en-US')} IQD</strong></div>
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor="qt-notes">{L('ملاحظات', 'Notes')}</label>
        <input id="qt-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
      </div>
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor="qt-terms">{L('الشروط', 'Terms')}</label>
        <input id="qt-terms" value={terms} onChange={(e) => setTerms(e.target.value)} maxLength={1000} />
      </div>
      {msg && (
        <div role={msg.tone === 'err' ? 'alert' : 'status'} className={msg.tone === 'err' ? 'adm-empty' : undefined} style={{ gridColumn: '1 / -1' }}>
          {msg.text}
        </div>
      )}
      <div className="adm-filter-actions">
        <button type="button" className="btn btn-primary" onClick={save} disabled={busy || lines.length === 0}>
          {busy ? L('جارٍ الحفظ…', 'Saving…') : L('حفظ', 'Save')}
        </button>
      </div>
    </div>
  );
}
