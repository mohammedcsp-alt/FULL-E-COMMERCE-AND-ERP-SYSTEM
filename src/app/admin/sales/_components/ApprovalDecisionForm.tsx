'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

/**
 * Approve / reject controls for one pending request. The maker never sees the controls; the server refuses a maker
 * decision anyway (FORBIDDEN), so hiding them is only a usability measure.
 */
export function ApprovalDecisionForm({ requestId, makerId, viewerId, locale }: { requestId: string; makerId: string; viewerId: string; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (makerId === viewerId) {
    return <p className="field-help">{L('أنت صاحب هذا الطلب. يحتاج اعتماده شخص ثانٍ.', 'You made this request. A second person must decide it.')}</p>;
  }

  async function decide(approve: boolean) {
    setError(null);
    setBusy(true);
    const res = await api(`/api/v1/sales/approvals/${requestId}/decide`, { method: 'POST', body: { approve, reason }, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  return (
    <form onSubmit={(e) => e.preventDefault()} aria-label={L('قرار الاعتماد', 'Approval decision')}>
      <div className="field">
        <label htmlFor={`decision-${requestId}`}>{L('سبب القرار', 'Decision reason')}</label>
        <input id={`decision-${requestId}`} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} />
      </div>
      {error && <div role="alert" className="adm-empty">{error}</div>}
      <div className="adm-filter-actions">
        <button type="button" className="btn btn-primary" disabled={busy || reason.trim().length < 3} onClick={() => decide(true)}>{L('اعتماد', 'Approve')}</button>
        <button type="button" className="btn btn-danger" disabled={busy || reason.trim().length < 3} onClick={() => decide(false)}>{L('رفض', 'Reject')}</button>
      </div>
    </form>
  );
}
