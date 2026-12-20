'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client-api';

/**
 * Submit (maker) and decide (checker). The server enforces the same rules; hiding a button is only a UI convenience.
 */
export function CreditNoteActions({
  noteId,
  status,
  approvalRequestId,
  canSubmit,
  canDecide,
  locale,
}: {
  noteId: string;
  status: string;
  approvalRequestId: string | null;
  canSubmit: boolean;
  canDecide: boolean;
  locale: 'ar' | 'en';
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submitDraft() {
    setBusy(true);
    setMsg(null);
    const res = await api(`/api/v1/sales/credit-notes/${noteId}/submit`, { method: 'POST' });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    setMsg({ tone: 'ok', text: L('أُرسل للاعتماد من شخص آخر.', 'Sent for approval by a second person.') });
    router.refresh();
  }

  async function decide(approve: boolean) {
    if (!approvalRequestId) return;
    if (reason.trim().length < 3) return setMsg({ tone: 'err', text: L('اكتب سبب القرار (3 أحرف على الأقل).', 'Give a reason for the decision (at least 3 characters).') });
    setBusy(true);
    setMsg(null);
    const res = await api(`/api/v1/sales/approvals/${approvalRequestId}/decide`, { method: 'POST', body: { approve, reason } });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    setMsg({ tone: 'ok', text: approve ? L('تم الاعتماد وترحيل الإشعار.', 'Approved and posted.') : L('تم الرفض.', 'Rejected.') });
    router.refresh();
  }

  return (
    <div className="adm-filters" style={{ gridColumn: '1 / -1' }}>
      {status === 'DRAFT' && canSubmit && (
        <button type="button" className="btn btn-primary" onClick={submitDraft} disabled={busy}>
          {L('إرسال للاعتماد', 'Submit for approval')}
        </button>
      )}
      {status === 'PENDING_APPROVAL' && canDecide && (
        <>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="cn-decision-reason">{L('سبب القرار', 'Decision reason')}</label>
            <input id="cn-decision-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </div>
          <div className="adm-filter-actions">
            <button type="button" className="btn btn-primary" onClick={() => decide(true)} disabled={busy}>
              {L('اعتماد وترحيل', 'Approve and post')}
            </button>
            <button type="button" className="btn" onClick={() => decide(false)} disabled={busy}>
              {L('رفض', 'Reject')}
            </button>
          </div>
        </>
      )}
      {status === 'PENDING_APPROVAL' && !canDecide && <p className="field-help">{L('بانتظار اعتماد شخص آخر غير من أنشأ الإشعار.', 'Waiting for approval by someone other than the creator.')}</p>}
      {msg && (
        <div role="status" className={msg.tone === 'err' ? 'adm-empty' : undefined}>
          {msg.text}
        </div>
      )}
    </div>
  );
}
