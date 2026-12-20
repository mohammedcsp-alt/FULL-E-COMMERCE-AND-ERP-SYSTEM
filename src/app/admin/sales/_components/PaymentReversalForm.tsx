'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

/** Opens a reversal request. The payment keeps counting until a second person approves. */
export function PaymentReversalForm({ paymentId, locale }: { paymentId: string; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await api(`/api/v1/sales/payments/${paymentId}/reverse`, { method: 'POST', body: { reason }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  return (
    <form onSubmit={submit} aria-label={L('طلب عكس الدفعة', 'Request reversal')}>
      <p className="field-help">{L('العكس يحتاج اعتماد شخص ثانٍ. تبقى الدفعة سارية حتى الاعتماد.', 'Reversal needs a second person’s approval. The payment stays in effect until then.')}</p>
      <div className="field">
        <label htmlFor="rev-reason">{L('سبب العكس', 'Reversal reason')}</label>
        <input id="rev-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required />
      </div>
      {error && <div role="alert" className="adm-empty">{error}</div>}
      <button type="submit" className="btn btn-danger" disabled={busy}>{L('طلب العكس', 'Request reversal')}</button>
    </form>
  );
}
