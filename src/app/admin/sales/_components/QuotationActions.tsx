'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Addr = { id: string; label: string; detail: string };

/** Lifecycle actions. The server enforces every transition, permission, price, stock and discount rule. */
export function QuotationActions({
  id,
  status,
  archived,
  maxDiscountPct,
  canManage,
  canConvert,
  addresses,
  locale,
}: {
  id: string;
  status: string;
  archived: boolean;
  maxDiscountPct: number;
  canManage: boolean;
  canConvert: boolean;
  addresses: Addr[];
  locale: 'ar' | 'en';
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [percent, setPercent] = useState(maxDiscountPct + 1);
  const [addressId, setAddressId] = useState(addresses[0]?.id ?? '');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(path: string, body: unknown, okText: string, after?: (data: Record<string, unknown>) => void) {
    setBusy(true);
    setMsg(null);
    const res = await api<Record<string, unknown>>(path, { method: 'POST', body, idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    setMsg({ tone: 'ok', text: okText });
    if (after) return after(res.data);
    router.refresh();
  }

  const act = (action: 'send' | 'accept' | 'reject' | 'cancel') =>
    run(`/api/v1/sales/quotations/${id}/transition`, { action, reason: reason || null }, L('تم التحديث.', 'Updated.'));

  return (
    <div className="qt-actions-panel">
      {canManage && (status === 'DRAFT' || status === 'SENT' || status === 'ACCEPTED') && (
        <div className="qt-field">
          <label htmlFor="qt-reason">{L('السبب (للرفض أو الإلغاء)', 'Reason (for rejection or cancellation)')}</label>
          <input id="qt-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </div>
      )}
      <div className="qt-actions">
        {canManage && status === 'SENT' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('accept')}>{L('تسجيل القبول', 'Record acceptance')}</button>}
        {canManage && status === 'SENT' && <button type="button" className="btn" disabled={busy || reason.trim().length < 3} onClick={() => act('reject')}>{L('تسجيل الرفض', 'Record rejection')}</button>}
        {canManage && ['DRAFT', 'SENT', 'ACCEPTED'].includes(status) && <button type="button" className="btn" disabled={busy || reason.trim().length < 3} onClick={() => act('cancel')}>{L('إلغاء العرض', 'Cancel quotation')}</button>}
        {canManage && status === 'DRAFT' && !archived && (
          <button type="button" className="btn" disabled={busy} onClick={() => run(`/api/v1/sales/quotations/${id}/archive`, undefined, L('نُقل إلى المهملات.', 'Moved to trash.'), () => router.push('/admin/sales/quotations'))}>
            {L('نقل إلى المهملات', 'Move to trash')}
          </button>
        )}
        {canManage && archived && (
          <button type="button" className="btn" disabled={busy} onClick={() => run(`/api/v1/sales/quotations/${id}/restore`, undefined, L('تمت الاستعادة.', 'Restored.'))}>{L('استعادة', 'Restore')}</button>
        )}
        {canManage && (
          <button type="button" className="btn" disabled={busy} onClick={() => run(`/api/v1/sales/quotations/${id}/duplicate`, undefined, L('تم إنشاء نسخة.', 'Copy created.'), (d) => router.push(`/admin/sales/quotations/${String(d.id)}`))}>
            {L('نسخ كعرض جديد', 'Duplicate as new')}
          </button>
        )}
      </div>
      {canManage && status === 'DRAFT' && (
        <div className="qt-override">
          <div className="qt-field">
            <label htmlFor="qt-override-pct">{L('نسبة الخصم المطلوب اعتمادها %', 'Discount percent needing approval')}</label>
            <input id="qt-override-pct" type="number" min={maxDiscountPct + 1} max={100} value={percent} dir="ltr" onChange={(e) => setPercent(Number(e.target.value) || 0)} />
          </div>
          <div className="qt-field">
            <label htmlFor="qt-override-reason">{L('سبب الخصم الاستثنائي', 'Reason for the override')}</label>
            <input id="qt-override-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </div>
          <button type="button" className="btn" disabled={busy || reason.trim().length < 3 || percent <= maxDiscountPct || percent > 100} onClick={() => run(`/api/v1/sales/quotations/${id}/discount-override`, { percent, reason: reason.trim() }, L('أُرسل طلب الاعتماد إلى مدقق آخر.', 'Override request sent to a second approver.'))}>
            {L('طلب خصم استثنائي', 'Request discount override')}
          </button>
        </div>
      )}
      {canConvert && status === 'ACCEPTED' && (
        <div className="qt-field">
          <label htmlFor="qt-address">{L('عنوان التسليم', 'Delivery address')}</label>
          <select id="qt-address" value={addressId} onChange={(e) => setAddressId(e.target.value)}>
            {addresses.map((a) => (<option key={a.id} value={a.id}>{a.label} — {a.detail}</option>))}
          </select>
          <button type="button" className="btn btn-primary" disabled={busy || !addressId} onClick={() => run(`/api/v1/sales/quotations/${id}/convert`, { addressId }, L('تم إنشاء أمر البيع.', 'Sales order created.'))}>
            {L('تحويل إلى أمر بيع', 'Convert to sales order')}
          </button>
        </div>
      )}
      {msg && <div role={msg.tone === 'err' ? 'alert' : 'status'} className={msg.tone === 'err' ? 'adm-empty' : 'qt-ok'}>{msg.text}</div>}
    </div>
  );
}
