'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Line = { sku: string; title: string; invoicedQty: number; remainingQty: number };

/** Issues a delivery note for chosen quantities. Quantities are capped to what remains invoiced; no prices are shown or sent. */
export function DeliveryNoteForm({ orderId, lines, locale }: { orderId: string; lines: Line[]; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [courierName, setCourierName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const chosen = lines.filter((l) => Number(qty[l.sku]) > 0).map((l) => ({ sku: l.sku, qty: Number(qty[l.sku]) }));
    if (chosen.length === 0) return setError(L('أدخل كمية لبند واحد على الأقل.', 'Enter a quantity for at least one line.'));
    setBusy(true);
    const res = await api<{ id: string }>('/api/v1/sales/delivery-notes', {
      method: 'POST',
      body: { orderId, lines: chosen, courierName: courierName || undefined, note: note || undefined },
      idempotencyKey: newIdempotencyKey(),
    });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.push(`/admin/sales/delivery-notes/${res.data.id}`);
  }

  return (
    <form onSubmit={submit} className="adm-filters" aria-label={L('إشعار تسليم جديد', 'New delivery note')}>
      <div className="table-wrap adm-table" style={{ gridColumn: '1 / -1' }}>
        <table>
          <thead>
            <tr>
              <th>{L('الرمز', 'SKU')}</th>
              <th>{L('الصنف', 'Item')}</th>
              <th className="num">{L('المفوترة', 'Invoiced')}</th>
              <th className="num">{L('المتبقي للتسليم', 'Remaining to dispatch')}</th>
              <th className="num">{L('الكمية للتسليم', 'Qty to dispatch')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.sku}>
                <td className="code">{l.sku}</td>
                <td>{l.title}</td>
                <td className="num">{l.invoicedQty}</td>
                <td className="num">{l.remainingQty}</td>
                <td className="num">
                  <input aria-label={`${L('الكمية', 'Qty')} ${l.sku}`} type="number" min={0} max={l.remainingQty} value={qty[l.sku] ?? ''} onChange={(e) => setQty({ ...qty, [l.sku]: e.target.value })} dir="ltr" disabled={l.remainingQty === 0} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="field">
        <label htmlFor="dn-courier">{L('شركة التوصيل', 'Courier')}</label>
        <input id="dn-courier" value={courierName} onChange={(e) => setCourierName(e.target.value)} maxLength={120} />
      </div>
      <div className="field">
        <label htmlFor="dn-note">{L('ملاحظة', 'Note')}</label>
        <input id="dn-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </div>
      {error && (
        <div role="alert" className="adm-empty" style={{ gridColumn: '1 / -1' }}>
          {error}
        </div>
      )}
      <div className="adm-filter-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? L('جارٍ الإصدار…', 'Issuing…') : L('إصدار إشعار التسليم', 'Issue delivery note')}
        </button>
      </div>
    </form>
  );
}
