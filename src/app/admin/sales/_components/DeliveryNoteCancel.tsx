'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

/** Cancels an issued delivery note with a reason. The note stays on record; its quantities become issuable again. */
export function DeliveryNoteCancel({ noteId, locale }: { noteId: string; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await api(`/api/v1/sales/delivery-notes/${noteId}/cancel`, { method: 'POST', body: { reason }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  return (
    <form onSubmit={submit} aria-label={L('إلغاء إشعار التسليم', 'Cancel delivery note')}>
      <div className="field">
        <label htmlFor="dn-cancel-reason">{L('سبب الإلغاء', 'Cancellation reason')}</label>
        <input id="dn-cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required />
      </div>
      {error && <div role="alert" className="adm-empty">{error}</div>}
      <button type="submit" className="btn btn-danger" disabled={busy}>{busy ? L('جارٍ الإلغاء…', 'Cancelling…') : L('إلغاء الإشعار', 'Cancel note')}</button>
    </form>
  );
}
