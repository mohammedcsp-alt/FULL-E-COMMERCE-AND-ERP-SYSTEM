'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Line = { sku: string; title: string; requestedQty: number; receivedQty: number | null; disposition: string | null };

/**
 * Return workflow controls. Each control appears only when the state and the viewer's role allow it. The server enforces
 * every rule again (second-person approval, single restock, receipt before inspection).
 */
export function ReturnActions({
  returnId, status, lines, locale, canManage, canApprove, isRequester, canDraftCredit, hasCredit,
}: {
  returnId: string; status: string; lines: Line[]; locale: 'ar' | 'en';
  canManage: boolean; canApprove: boolean; isRequester: boolean; canDraftCredit: boolean; hasCredit: boolean;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [received, setReceived] = useState<Record<string, string>>({});
  const [cond, setCond] = useState<Record<string, 'GOOD' | 'DAMAGED'>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(path: string, body: unknown) {
    setError(null);
    setBusy(true);
    const res = await api(`/api/v1/sales/returns/${returnId}/${path}`, { method: 'POST', body, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.refresh();
  }

  const toInspect = lines.filter((l) => l.disposition === null && (l.receivedQty ?? 0) > 0);

  return (
    <div className="adm-filters" style={{ gridTemplateColumns: '1fr' }}>
      {status === 'REQUESTED' && canApprove && !isRequester && (
        <div className="field">
          <label htmlFor="rt-reason">{L('سبب القرار', 'Decision reason')}</label>
          <input id="rt-reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} />
          <div className="adm-filter-actions">
            <button type="button" className="btn btn-primary" disabled={busy || reason.trim().length < 3} onClick={() => call('decide', { approve: true, reason })}>{L('اعتماد المرتجع', 'Approve return')}</button>
            <button type="button" className="btn btn-danger" disabled={busy || reason.trim().length < 3} onClick={() => call('decide', { approve: false, reason })}>{L('رفض', 'Reject')}</button>
          </div>
        </div>
      )}
      {status === 'REQUESTED' && isRequester && canManage && (
        <div className="adm-filter-actions">
          <button type="button" className="btn" disabled={busy || reason.trim().length < 3} onClick={() => call('cancel', { reason })}>{L('إلغاء الطلب (سبب في الحقل أعلاه)', 'Cancel request (reason in the field above)')}</button>
        </div>
      )}
      {status === 'APPROVED' && canManage && (
        <form onSubmit={(e) => { e.preventDefault(); call('receive', { receipts: lines.map((l) => ({ sku: l.sku, receivedQty: Number(received[l.sku] ?? 0) })) }); }} aria-label={L('استلام البضاعة', 'Receive goods')}>
          <table>
            <thead><tr><th>{L('الرمز', 'SKU')}</th><th className="num">{L('المطلوب', 'Requested')}</th><th className="num">{L('المستلم', 'Received')}</th></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.sku}>
                  <td className="code">{l.sku}</td>
                  <td className="num">{l.requestedQty}</td>
                  <td className="num"><input aria-label={`${L('المستلم', 'Received')} ${l.sku}`} type="number" min={0} max={l.requestedQty} value={received[l.sku] ?? ''} onChange={(e) => setReceived({ ...received, [l.sku]: e.target.value })} dir="ltr" /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="adm-filter-actions"><button type="submit" className="btn btn-primary" disabled={busy}>{L('تسجيل الاستلام', 'Record receipt')}</button></div>
        </form>
      )}
      {status === 'RECEIVED' && canManage && toInspect.length > 0 && (
        <form onSubmit={(e) => { e.preventDefault(); call('inspect', { decisions: toInspect.map((l) => ({ sku: l.sku, condition: cond[l.sku] ?? 'GOOD' })) }); }} aria-label={L('فحص البضاعة', 'Inspect goods')}>
          <table>
            <thead><tr><th>{L('الرمز', 'SKU')}</th><th className="num">{L('المستلم', 'Received')}</th><th>{L('الحالة', 'Condition')}</th></tr></thead>
            <tbody>
              {toInspect.map((l) => (
                <tr key={l.sku}>
                  <td className="code">{l.sku}</td>
                  <td className="num">{l.receivedQty}</td>
                  <td>
                    <select aria-label={`${L('الحالة', 'Condition')} ${l.sku}`} value={cond[l.sku] ?? 'GOOD'} onChange={(e) => setCond({ ...cond, [l.sku]: e.target.value as 'GOOD' | 'DAMAGED' })}>
                      <option value="GOOD">{L('سليم — إعادة للمخزون', 'Good — restock')}</option>
                      <option value="DAMAGED">{L('تالف — إتلاف دون إعادة للمخزون', 'Damaged — scrap, no restock')}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="adm-filter-actions"><button type="submit" className="btn btn-primary" disabled={busy}>{L('تأكيد الفحص', 'Confirm inspection')}</button></div>
        </form>
      )}
      {(status === 'RECEIVED' || status === 'CLOSED') && canDraftCredit && !hasCredit && (
        <div className="adm-filter-actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => call('credit-note', {})}>{L('إنشاء مسودة إشعار دائن', 'Draft credit note')}</button>
        </div>
      )}
      {error && <div role="alert" className="adm-empty">{error}</div>}
    </div>
  );
}
