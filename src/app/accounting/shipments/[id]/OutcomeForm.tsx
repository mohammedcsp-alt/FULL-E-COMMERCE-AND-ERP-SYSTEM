'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

const OPTIONS = [
  { v: 'DELIVERED_REPORTED', ar: 'تم التوصيل (أبلغت الشركة)', en: 'Delivered (reported by courier)' },
  { v: 'PARTIALLY_REJECTED', ar: 'رُفض جزء من الشحنة', en: 'Partially rejected' },
  { v: 'REJECTED', ar: 'رُفضت الشحنة كاملة', en: 'Fully rejected' },
  { v: 'RETURNED', ar: 'أُعيدت الشحنة للمخزن', en: 'Returned to warehouse' },
] as const;

/** Records the courier's outcome once. Returned or rejected goods are then handled through a Sales Return. */
export function OutcomeForm({ shipmentId, locale }: { shipmentId: string; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [outcome, setOutcome] = useState<(typeof OPTIONS)[number]['v']>('DELIVERED_REPORTED');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await api(`/api/v1/accounting/shipments/${shipmentId}/outcome`, { method: 'POST', body: { outcome, reason }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="stack" aria-label={L('تسجيل نتيجة التوصيل', 'Record delivery outcome')}>
      <p className="field-help">{L('تُسجَّل النتيجة مرة واحدة من تقرير الشركة. لا تغيّر المخزون ولا المبالغ.', 'Recorded once from the courier report. Does not change stock or money.')}</p>
      <div className="field">
        <label htmlFor="outcome-select">{L('النتيجة', 'Outcome')}</label>
        <select id="outcome-select" value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
          {OPTIONS.map((o) => (<option key={o.v} value={o.v}>{locale === 'ar' ? o.ar : o.en}</option>))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="outcome-reason">{L('المرجع أو السبب', 'Courier reference or reason')}</label>
        <input id="outcome-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required />
      </div>
      {error && <div role="alert" className="field-help">{error}</div>}
      <button type="submit" className="btn" disabled={busy}>{busy ? L('جارٍ الحفظ…', 'Saving…') : L('تسجيل النتيجة', 'Record outcome')}</button>
    </form>
  );
}
