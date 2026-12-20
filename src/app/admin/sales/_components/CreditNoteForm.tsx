'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Line = { sku: string; title: string; qty: number; lineTotal: string };

/** Draft credit note against one issued invoice. Posting still needs a second person's approval. */
export function CreditNoteForm({ invoiceId, lines, locale }: { invoiceId: string; lines: Line[]; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const chosen = lines
      .filter((l) => Number(qty[l.sku]) > 0 || (amount[l.sku] ?? '') !== '')
      .map((l) => ({ sku: l.sku, qty: Number(qty[l.sku] ?? 0), amount: (amount[l.sku] ?? '').trim() }));
    if (chosen.length === 0) return setError(L('أدخل كمية ومبلغاً لبند واحد على الأقل.', 'Enter a quantity and amount for at least one line.'));
    setBusy(true);
    const res = await api<{ id: string }>('/api/v1/sales/credit-notes', { method: 'POST', body: { invoiceId, reason, lines: chosen }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.push(`/admin/sales/credit-notes/${res.data.id}`);
  }

  return (
    <form onSubmit={submit} className="adm-filters" aria-label={L('إشعار دائن جديد', 'New credit note')}>
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor="cn-reason">{L('السبب', 'Reason')}</label>
        <input id="cn-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required minLength={3} />
      </div>
      <div className="table-wrap adm-table" style={{ gridColumn: '1 / -1' }}>
        <table>
          <thead>
            <tr>
              <th>{L('الرمز', 'SKU')}</th>
              <th>{L('الصنف', 'Item')}</th>
              <th className="num">{L('الكمية المفوترة', 'Invoiced qty')}</th>
              <th className="num">{L('الكمية المرتجعة', 'Qty to credit')}</th>
              <th className="num">{L('المبلغ (د.ع)', 'Amount (IQD)')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.sku}>
                <td className="code">{l.sku}</td>
                <td>{l.title}</td>
                <td className="num">{l.qty}</td>
                <td className="num">
                  <input aria-label={`${L('الكمية', 'Qty')} ${l.sku}`} type="number" min={0} max={l.qty} value={qty[l.sku] ?? ''} onChange={(e) => setQty({ ...qty, [l.sku]: e.target.value })} dir="ltr" />
                </td>
                <td className="num">
                  <input aria-label={`${L('المبلغ', 'Amount')} ${l.sku}`} inputMode="numeric" value={amount[l.sku] ?? ''} onChange={(e) => setAmount({ ...amount, [l.sku]: e.target.value })} placeholder="0" dir="ltr" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && (
        <div role="alert" className="adm-empty" style={{ gridColumn: '1 / -1' }}>
          {error}
        </div>
      )}
      <div className="adm-filter-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? L('جارٍ الحفظ…', 'Saving…') : L('حفظ كمسودة', 'Save as draft')}
        </button>
      </div>
    </form>
  );
}
