'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client-api';

type Props = {
  id: string;
  orderNumber: string;
  status: 'DRAFT' | 'SUBMITTED' | 'ON_HOLD_LOCAL' | 'CANCELLATION_REQUESTED' | 'CANCELLED';
  archived: boolean;
  canManage: boolean;
  canDecideCancellation: boolean;
  cancellationByMe: boolean;
  locale: 'ar' | 'en';
};

/** Lifecycle actions for one sales order. Each action is a server call that is permission-checked and audited. */
export function SalesOrderActions({ id, orderNumber, status, archived, canManage, canDecideCancellation, cancellationByMe, locale }: Props) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [decisionReason, setDecisionReason] = useState('');
  const [note, setNote] = useState('');

  async function run(path: string, body?: unknown, after?: () => void) {
    setBusy(true);
    setError(null);
    const res = await api(path, { method: 'POST', body });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    after?.();
    router.refresh();
  }

  const isDraft = status === 'DRAFT' && !archived;
  const canRequestCancel = canManage && (status === 'SUBMITTED' || status === 'ON_HOLD_LOCAL');
  const canDecide = canDecideCancellation && status === 'CANCELLATION_REQUESTED' && !cancellationByMe;

  return (
    <div className="qt-actions">
      {error && <div role="alert" className="adm-empty">{error}</div>}
      <div className="qt-filter-actions">
        {canManage && isDraft && (
          <>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(`/api/v1/sales/orders/${id}/issue`)}>{L('إصدار أمر البيع', 'Issue sales order')}</button>
            <button type="button" className="btn qt-danger" disabled={busy} onClick={() => run(`/api/v1/sales/orders/${id}/archive`)}>{L('نقل إلى المهملات', 'Move to trash')}</button>
          </>
        )}
        {canManage && archived && (
          <button type="button" className="btn" disabled={busy} onClick={() => run(`/api/v1/sales/orders/${id}/restore`)}>{L('استعادة', 'Restore')}</button>
        )}
        {canRequestCancel && (
          <button type="button" className="btn qt-danger" disabled={busy} onClick={() => setCancelOpen((o) => !o)}>{L('طلب إلغاء', 'Request cancellation')}</button>
        )}
      </div>

      {cancelOpen && canRequestCancel && (
        <div className="qt-override">
          <label className="qt-field">{L('سبب الإلغاء (3 أحرف على الأقل)', 'Cancellation reason (at least 3 characters)')}
            <input value={cancelReason} maxLength={300} onChange={(e) => setCancelReason(e.target.value)} />
          </label>
          <p className="qt-sub">{L('يحتاج الإلغاء إلى موافقة مدير آخر. يُفرَّغ المخزون المحجوز بعد الموافقة فقط.', 'Cancellation needs a second manager’s approval. Reserved stock is released only after approval.')}</p>
          <button type="button" className="btn btn-primary" disabled={busy || cancelReason.trim().length < 3} onClick={() => run(`/api/v1/sales/orders/${id}/cancel`, { reason: cancelReason.trim() }, () => setCancelOpen(false))}>
            {L('إرسال طلب الإلغاء', 'Send cancellation request')}
          </button>
        </div>
      )}

      {canDecide && (
        <div className="qt-override">
          <p>{L(`طلب إلغاء معلّق لأمر البيع ${orderNumber}. القرار يجب أن يكون من مدير آخر.`, `Cancellation pending for ${orderNumber}. The decision must come from a different manager.`)}</p>
          <label className="qt-field">{L('ملاحظة القرار', 'Decision note')}
            <input value={decisionReason} maxLength={300} onChange={(e) => setDecisionReason(e.target.value)} />
          </label>
          <div className="qt-filter-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(`/api/v1/sales/orders/${id}/cancel`, { decide: true, approve: true, reason: decisionReason })}>{L('موافقة على الإلغاء', 'Approve cancellation')}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => run(`/api/v1/sales/orders/${id}/cancel`, { decide: true, approve: false, reason: decisionReason })}>{L('رفض الطلب', 'Reject request')}</button>
          </div>
        </div>
      )}

      {canManage && (
        <div className="qt-note-compose">
          <label className="qt-field">{L('ملاحظة داخلية', 'Internal note')}
            <textarea rows={2} maxLength={1000} value={note} placeholder={L('اكتب ملاحظة داخلية…', 'Write an internal note…')} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="button" className="btn" disabled={busy || note.trim().length === 0} onClick={() => run(`/api/v1/sales/orders/${id}/notes`, { body: note.trim() }, () => setNote(''))}>
            {L('إضافة ملاحظة', 'Add note')}
          </button>
        </div>
      )}

      <div className="qt-filter-actions">
        <Link className="btn" href={`/admin/sales/orders/${id}/print?lang=${locale}`}>{L('معاينة / PDF', 'Preview / PDF')}</Link>
      </div>
    </div>
  );
}
