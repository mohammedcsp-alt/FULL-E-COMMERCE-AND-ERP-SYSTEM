'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Line = { sku: string; title: string; invoicedQty: number };

/** Requests a return. The server caps each SKU at what was invoiced and not already returned. */
export function ReturnRequestForm({ orderId, lines, locale }: { orderId: string; lines: Line[]; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const chosen = lines.filter((l) => Number(qty[l.sku]) > 0).map((l) => ({ sku: l.sku, qty: Number(qty[l.sku]) }));
    if (chosen.length === 0) return setError(L('أدخل كمية لبند واحد على الأقل.', 'Enter a quantity for at least one line.'));
    setBusy(true);
    const res = await api<{ id: string }>('/api/v1/sales/returns', { method: 'POST', body: { orderId, reason, lines: chosen }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.push(`/admin/sales/returns/${res.data.id}`);
  }

  return (
    <form onSubmit={submit} className="adm-filters" aria-label={L('طلب مرتجع', 'Return request')}>
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor="rt-new-reason">{L('السبب', 'Reason')}</label>
        <input id="rt-new-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required />
      </div>
      <div className="table-wrap adm-table" style={{ gridColumn: '1 / -1' }}>
        <table>
          <thead>
            <tr>
              <th>{L('الرمز', 'SKU')}</th>
              <th>{L('الصنف', 'Item')}</th>
              <th className="num">{L('المفوترة', 'Invoiced')}</th>
              <th className="num">{L('كمية المرتجع', 'Qty to return')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.sku}>
                <td className="code">{l.sku}</td>
                <td>{l.title}</td>
                <td className="num">{l.invoicedQty}</td>
                <td className="num"><input aria-label={`${L('الكمية', 'Qty')} ${l.sku}`} type="number" min={0} max={l.invoicedQty} value={qty[l.sku] ?? ''} onChange={(e) => setQty({ ...qty, [l.sku]: e.target.value })} dir="ltr" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <div role="alert" className="adm-empty" style={{ gridColumn: '1 / -1' }}>{error}</div>}
      <div className="adm-filter-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? L('جارٍ الحفظ…', 'Saving…') : L('تقديم طلب المرتجع', 'Submit return request')}</button>
      </div>
    </form>
  );
}
