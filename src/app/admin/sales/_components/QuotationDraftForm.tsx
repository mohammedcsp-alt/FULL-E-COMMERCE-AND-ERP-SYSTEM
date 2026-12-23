'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';
import { QuotationTimeline, type InternalNote, type TimelineEntry } from './QuotationTimeline';

const DISCOUNT_LIMIT_PERCENT = 10;

type Found = { id: string; sku: string; barcode: string | null; nameAr: string; nameEn: string; unitPrice: string | null; available: number | null };
export type DraftLine = {
  skuId: string;
  sku: string;
  title: string;
  qty: number;
  listUnitPrice: string | null;
  discountPct: number;
  note: string | null;
  available: number | null;
};
export type DraftInitial = {
  id?: string;
  customerId: string;
  customerLabel: string;
  issueDate: string;
  validityDays: number;
  notes: string | null;
  terms: string | null;
  items: DraftLine[];
  notesLog: InternalNote[];
  timeline: TimelineEntry[];
};

/** Price after a whole-percentage discount, rounded to whole dinars (same rule as the server). */
export function afterDiscount(list: number, pct: number): number {
  return Math.round((list * (100 - pct)) / 100);
}

function addDays(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Create a quotation, or edit a DRAFT. Prices are the customer's tier at save time; the server re-prices and enforces discounts. */
export function QuotationDraftForm({
  locale,
  initial,
  customers,
  canManage,
}: {
  locale: 'ar' | 'en';
  initial: DraftInitial;
  customers: { id: string; label: string }[];
  canManage: boolean;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [lines, setLines] = useState<DraftLine[]>(initial.items);
  const [issueDate, setIssueDate] = useState(initial.issueDate);
  const [validityDays, setValidityDays] = useState(initial.validityDays);
  const [notes, setNotes] = useState(initial.notes ?? '');
  const [terms, setTerms] = useState(initial.terms ?? '');
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const isNew = !initial.id;

  useEffect(() => {
    if (!initial.customerId || q.trim().length < 2) {
      setFound([]);
      return;
    }
    const t = setTimeout(async () => {
      const res = await api<Found[]>(`/api/v1/sales/quotations/lookup?customerId=${initial.customerId}&q=${encodeURIComponent(q.trim())}`);
      if (res.ok) setFound(res.data);
    }, 250);
    return () => clearTimeout(t);
  }, [q, initial.customerId]);

  const validUntil = useMemo(() => addDays(issueDate, validityDays), [issueDate, validityDays]);
  const total = lines.reduce((acc, l) => acc + afterDiscount(Number(l.listUnitPrice ?? 0), l.discountPct) * l.qty, 0);
  const needsOverride = lines.some((l) => l.discountPct > DISCOUNT_LIMIT_PERCENT);

  function add(f: Found) {
    if (lines.some((l) => l.skuId === f.id)) return;
    setLines([
      ...lines,
      { skuId: f.id, sku: f.sku, title: locale === 'ar' ? f.nameAr : f.nameEn || f.nameAr, qty: 1, listUnitPrice: f.unitPrice, discountPct: 0, note: null, available: f.available },
    ]);
    setQ('');
    setFound([]);
  }
  function patch(idx: number, change: Partial<DraftLine>) {
    setLines(lines.map((l, i) => (i === idx ? { ...l, ...change } : l)));
  }
  function reset() {
    setLines(initial.items);
    setIssueDate(initial.issueDate);
    setValidityDays(initial.validityDays);
    setNotes(initial.notes ?? '');
    setTerms(initial.terms ?? '');
    setMsg(null);
  }

  function payload() {
    return {
      items: lines.map((l) => ({ skuId: l.skuId, qty: l.qty, discountPct: l.discountPct, note: l.note || null })),
      issueDate: new Date(`${issueDate}T00:00:00+03:00`).toISOString(),
      validityDays,
      notes: notes.trim() || null,
      terms: terms.trim() || null,
    };
  }

  /** Saves the draft and returns its id, or null when the save failed (message shown). */
  async function saveDraft(): Promise<string | null> {
    const res = initial.id
      ? await api<{ id: string }>(`/api/v1/sales/quotations/${initial.id}`, { method: 'PUT', body: payload() })
      : await api<{ id: string }>('/api/v1/sales/quotations', { method: 'POST', body: { ...payload(), customerId: initial.customerId }, idempotencyKey: newIdempotencyKey() });
    if (!res.ok) {
      setMsg({ tone: 'err', text: res.message });
      return null;
    }
    return res.data.id;
  }

  async function onSave() {
    setBusy(true);
    setMsg(null);
    const id = await saveDraft();
    setBusy(false);
    if (!id) return;
    if (isNew) return router.replace(`/admin/sales/quotations/${id}`);
    setMsg({ tone: 'ok', text: L('تم حفظ المسودة.', 'Draft saved.') });
    router.refresh();
  }

  async function onIssue() {
    setBusy(true);
    setMsg(null);
    const id = await saveDraft();
    if (!id) return setBusy(false);
    const res = await api(`/api/v1/sales/quotations/${id}/transition`, { method: 'POST', body: { action: 'send' } });
    setBusy(false);
    if (!res.ok) {
      setMsg({ tone: 'err', text: res.message });
      return router.replace(`/admin/sales/quotations/${id}`);
    }
    router.replace(`/admin/sales/quotations/${id}`);
  }

  const labelOf = (f: Found) => (locale === 'ar' ? f.nameAr : f.nameEn || f.nameAr);
  const money = (n: number) => n.toLocaleString('en-US');
  const disabled = busy || !canManage;

  return (
    <div className="qt-editor">
      <div className="qt-editor-side">
        <QuotationTimeline locale={locale} quotationId={initial.id ?? null} notes={initial.notesLog} timeline={initial.timeline} canManage={canManage} />
      </div>
      <div className="qt-editor-main">
        <h2 className="qt-section-title">{L('تفاصيل عرض السعر', 'Quotation details')}</h2>
        <div className="qt-form-grid">
          <div className="qt-field">
            <label htmlFor="qt-branch">{L('الفرع', 'Branch')} *</label>
            <select id="qt-branch" disabled value="main"><option value="main">{L('الرئيسي', 'Main')}</option></select>
          </div>
          <div className="qt-field">
            <label htmlFor="qt-currency">{L('العملة', 'Currency')}</label>
            <select id="qt-currency" disabled value="IQD"><option value="IQD">IQD — {L('الدينار العراقي', 'Iraqi dinar')}</option></select>
          </div>
          <div className="qt-field qt-span-2">
            <label htmlFor="qt-customer">{L('العميل', 'Customer')}</label>
            {isNew ? (
              <select id="qt-customer" value={initial.customerId} onChange={(e) => router.push(e.target.value ? `/admin/sales/quotations/new?customer=${e.target.value}` : '/admin/sales/quotations/new')}>
                <option value="">{L('اختر العميل…', 'Choose a customer…')}</option>
                {customers.map((c) => (<option key={c.id} value={c.id}>{c.label}</option>))}
              </select>
            ) : (
              <input id="qt-customer" value={initial.customerLabel} disabled />
            )}
          </div>
          <div className="qt-field">
            <label htmlFor="qt-issue">{L('تاريخ الإصدار', 'Issue date')}</label>
            <input id="qt-issue" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} disabled={disabled} dir="ltr" />
          </div>
          <div className="qt-field">
            <label htmlFor="qt-validity">{L('تاريخ الصلاحية', 'Valid until')}</label>
            <div className="qt-validity">
              <input id="qt-validity" type="date" value={validUntil} min={issueDate} onChange={(e) => {
                const days = Math.round((new Date(`${e.target.value}T00:00:00Z`).getTime() - new Date(`${issueDate}T00:00:00Z`).getTime()) / 86400000);
                if (days >= 1 && days <= 90) setValidityDays(days);
              }} disabled={disabled} dir="ltr" />
              <span className="qt-sub">{validityDays} {L('أيام (الافتراضي 7)', 'days (default 7)')}</span>
            </div>
          </div>
        </div>

        <h3 className="qt-section-title">{L('المنتجات', 'Products')}</h3>
        {initial.customerId && canManage && (
          <div className="qt-product-search">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={60} placeholder={L('البحث بالاسم أو الرمز أو الباركود', 'Search by name, SKU or barcode')} aria-label={L('البحث عن منتج', 'Find a product')} />
            {found.length > 0 && (
              <ul className="qt-found" role="listbox">
                {found.map((f) => (
                  <li key={f.id}>
                    <button type="button" className="qt-found-btn" onClick={() => add(f)}>
                      <span>{labelOf(f)}</span>
                      <span className="qt-sub code">{f.sku}{f.barcode ? ` · ${f.barcode}` : ''} · {f.unitPrice ? `${money(Number(f.unitPrice))} IQD` : L('بلا سعر', 'no price')} · {f.available === null ? '' : `${L('المتوفر', 'Available')}: ${f.available}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {!initial.customerId && <div className="qt-locked">🔒 {L('اختر العميل أولاً لإضافة المنتجات.', 'Choose the customer first to add products.')}</div>}

        <div className="qt-tablewrap">
          <table className="qt-table qt-lines">
            <thead>
              <tr>
                <th>#</th>
                <th>{L('المنتج', 'Product')}</th>
                <th className="num">{L('الكمية', 'Qty')}</th>
                <th className="num">{L('السعر', 'Price')}</th>
                <th className="num">{L('الخصم %', 'Discount %')}</th>
                <th className="num">{L('السعر بعد الخصم', 'Price after discount')}</th>
                <th className="num">{L('إجمالي السطر', 'Line total')}</th>
                <th>{L('ملاحظة', 'Note')}</th>
                <th><span className="sr-only">{L('حذف', 'Remove')}</span></th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={9} className="muted">{L('لم تُضف أي منتجات بعد.', 'No products added yet.')}</td></tr>
              )}
              {lines.map((l, idx) => {
                const list = Number(l.listUnitPrice ?? 0);
                const unit = afterDiscount(list, l.discountPct);
                return (
                  <tr key={l.skuId}>
                    <td className="num">{idx + 1}</td>
                    <td>
                      <div>{l.title}</div>
                      <div className="qt-sub code">{l.sku}</div>
                      {l.available !== null && <div className={`qt-sub${l.available < l.qty ? ' qt-warn' : ''}`}>{L('المتوفر', 'Available')}: {l.available}</div>}
                    </td>
                    <td className="num">
                      <input aria-label={`${L('الكمية', 'Qty')} ${l.sku}`} type="number" min={1} value={l.qty} dir="ltr" disabled={disabled} onChange={(e) => patch(idx, { qty: Math.max(1, Number(e.target.value) || 1) })} />
                    </td>
                    <td className="num">{l.listUnitPrice ? money(list) : '—'}</td>
                    <td className="num">
                      <input aria-label={`${L('الخصم', 'Discount')} ${l.sku}`} type="number" min={0} max={100} value={l.discountPct} dir="ltr" disabled={disabled} onChange={(e) => patch(idx, { discountPct: Math.min(100, Math.max(0, Math.trunc(Number(e.target.value) || 0))) })} />
                      {l.discountPct > DISCOUNT_LIMIT_PERCENT && <div className="qt-sub qt-warn">{L('يتطلب اعتماد خصم استثنائي بعد حفظ المسودة.', 'Needs an approved discount override after the draft is saved.')}</div>}
                    </td>
                    <td className="num">{l.listUnitPrice ? money(unit) : '—'}</td>
                    <td className="num">{l.listUnitPrice ? money(unit * l.qty) : '—'}</td>
                    <td>
                      <input aria-label={`${L('ملاحظة', 'Note')} ${l.sku}`} value={l.note ?? ''} maxLength={300} disabled={disabled} onChange={(e) => patch(idx, { note: e.target.value || null })} />
                    </td>
                    <td>
                      <button type="button" className="btn btn-small" disabled={disabled} onClick={() => setLines(lines.filter((_, i) => i !== idx))}>{L('حذف', 'Remove')}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="qt-total">
          <span className="qt-sub">{lines.length} {L('عنصر', 'item(s)')}</span>
          <strong className="num code">{L('الإجمالي الكلي', 'Grand total')}: {money(total)} IQD</strong>
        </div>

        <div className="qt-form-grid">
          <div className="qt-field qt-span-2">
            <label htmlFor="qt-notes">{L('ملاحظة عامة', 'General note')}</label>
            <textarea id="qt-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} disabled={disabled} />
          </div>
          <div className="qt-field">
            <label htmlFor="qt-terms">{L('الشروط', 'Terms')}</label>
            <input id="qt-terms" value={terms} onChange={(e) => setTerms(e.target.value)} maxLength={1000} disabled={disabled} />
          </div>
        </div>

        {msg && <div role={msg.tone === 'err' ? 'alert' : 'status'} className={msg.tone === 'err' ? 'adm-empty' : 'qt-ok'}>{msg.text}</div>}
        {needsOverride && <div className="qt-sub qt-warn">{L('بعض الخصومات تتجاوز الحد المسموح.', 'Some discounts exceed the staff limit.')}</div>}

        {canManage && (
          <div className="qt-actions">
            <button type="button" className="btn" onClick={() => router.push('/admin/sales/quotations')}>{L('إلغاء', 'Cancel')}</button>
            <button type="button" className="btn" onClick={reset} disabled={busy}>{L('إعادة ضبط', 'Reset')}</button>
            <button type="button" className="btn" onClick={onSave} disabled={busy || lines.length === 0 || !initial.customerId}>{busy ? L('جارٍ الحفظ…', 'Saving…') : L('حفظ كمسودة', 'Save as draft')}</button>
            <button type="button" className="btn btn-primary" onClick={onIssue} disabled={busy || lines.length === 0 || !initial.customerId}>{L('إصدار عرض السعر', 'Issue quotation')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
