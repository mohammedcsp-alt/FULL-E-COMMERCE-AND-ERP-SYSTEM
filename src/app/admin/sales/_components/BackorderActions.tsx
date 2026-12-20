'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

/**
 * Backorder controls. Each control shows only when the viewer holds the permission and the state allows it. The server
 * enforces every rule again and checks the expected version, so a stale screen gets a conflict instead of overwriting.
 */
export function BackorderActions({
  backorderId, version, status, partialConsent, outstanding, allocated, locale, canManage, canPrioritize, currentPriority,
}: {
  backorderId: string; version: number; status: string; partialConsent: boolean; outstanding: number; allocated: number;
  locale: 'ar' | 'en'; canManage: boolean; canPrioritize: boolean; currentPriority: number;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [fulfilQty, setFulfilQty] = useState('');
  const [priority, setPriority] = useState(String(currentPriority));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const active = status === 'OPEN' || status === 'PARTIALLY_ALLOCATED' || status === 'ALLOCATED';

  async function call(path: string, body: unknown) {
    setError(null);
    setBusy(true);
    const res = await api(`/api/v1/sales/backorders/${backorderId}/${path}`, {
      method: 'POST',
      body: { ...(body as object), expectedVersion: version },
      idempotencyKey: newIdempotencyKey(),
    });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  const reasonOk = reason.trim().length >= 3;

  return (
    <div className="adm-filters" style={{ gridTemplateColumns: '1fr' }}>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {active && (canManage || canPrioritize) && (
        <div className="adm-filter-actions">
          <label htmlFor="bo-reason">{L('سبب (مطلوب للأفعال أدناه)', 'Reason (required for the actions below)')}</label>
          <input id="bo-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} />
        </div>
      )}
      {active && canManage && !partialConsent && (
        <div className="adm-filter-actions">
          <button type="button" className="btn" disabled={busy || !reasonOk} onClick={() => call('consent', { reason })}>
            {L('تسجيل موافقة العميل على التسليم الجزئي', 'Record customer consent for partial fulfilment')}
          </button>
        </div>
      )}
      {active && canManage && allocated > 0 && (
        <form
          onSubmit={(e) => { e.preventDefault(); call('fulfil', { qty: Number(fulfilQty) }); }}
          aria-label={L('تسليم كمية مخصّصة', 'Fulfil allocated quantity')}
          className="adm-filter-actions"
        >
          <label htmlFor="bo-fulfil">{L('الكمية المسلّمة (من المخصّص)', 'Quantity fulfilled (from allocated)')}</label>
          <input id="bo-fulfil" type="number" min={1} max={allocated} value={fulfilQty} onChange={(e) => setFulfilQty(e.target.value)} dir="ltr" />
          <button type="submit" className="btn btn-primary" disabled={busy || !(Number(fulfilQty) >= 1 && Number(fulfilQty) <= allocated)}>
            {L('تسجيل التسليم', 'Record fulfilment')}
          </button>
        </form>
      )}
      {active && canManage && (
        <div className="adm-filter-actions">
          <button type="button" className="btn btn-danger" disabled={busy || !reasonOk} onClick={() => call('cancel', { reason })}>
            {L(`إلغاء الكمية (${outstanding + allocated} وحدة) وتحرير المخصّص`, `Cancel backorder (${outstanding + allocated} unit(s)) and release allocation`)}
          </button>
        </div>
      )}
      {active && canPrioritize && (
        <form
          onSubmit={(e) => { e.preventDefault(); call('priority', { priority: Number(priority), reason }); }}
          aria-label={L('أولوية التخصيص', 'Allocation priority')}
          className="adm-filter-actions"
        >
          <label htmlFor="bo-priority">{L('الأولوية (-100 إلى 100، الأعلى أولاً)', 'Priority (-100 to 100, higher first)')}</label>
          <input id="bo-priority" type="number" min={-100} max={100} value={priority} onChange={(e) => setPriority(e.target.value)} dir="ltr" />
          <button type="submit" className="btn" disabled={busy || !reasonOk}>{L('حفظ الأولوية', 'Save priority')}</button>
        </form>
      )}
    </div>
  );
}
