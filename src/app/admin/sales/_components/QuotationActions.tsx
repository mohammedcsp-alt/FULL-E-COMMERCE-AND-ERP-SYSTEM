'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

type Addr = { id: string; label: string; detail: string };

/** Lifecycle actions. The server enforces every transition, permission, and price/stock check. */
export function QuotationActions({
  id,
  status,
  canManage,
  canConvert,
  addresses,
  locale,
}: {
  id: string;
  status: string;
  canManage: boolean;
  canConvert: boolean;
  addresses: Addr[];
  locale: 'ar' | 'en';
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [addressId, setAddressId] = useState(addresses[0]?.id ?? '');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: 'send' | 'accept' | 'reject' | 'cancel') {
    setBusy(true);
    setMsg(null);
    const res = await api(`/api/v1/sales/quotations/${id}/transition`, { method: 'POST', body: { action, reason: reason || null } });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    setMsg({ tone: 'ok', text: L('تم التحديث.', 'Updated.') });
    router.refresh();
  }

  async function duplicate() {
    setBusy(true);
    const res = await api<{ id: string }>(`/api/v1/sales/quotations/${id}/duplicate`, { method: 'POST', idempotencyKey: newIdempotencyKey() });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    router.push(`/admin/sales/quotations/${res.data.id}`);
  }

  async function convert() {
    setBusy(true);
    setMsg(null);
    const res = await api<{ orderNumber: string }>(`/api/v1/sales/quotations/${id}/convert`, { method: 'POST', body: { addressId } });
    setBusy(false);
    if (!res.ok) return setMsg({ tone: 'err', text: res.message });
    setMsg({ tone: 'ok', text: L(`تم إنشاء أمر البيع ${res.data.orderNumber}.`, `Sales order ${res.data.orderNumber} created.`) });
    router.refresh();
  }

  return (
    <div className="adm-filters" style={{ gridColumn: '1 / -1' }}>
      {canManage && (status === 'DRAFT' || status === 'SENT' || status === 'ACCEPTED' || status === 'EXPIRED' || status === 'REJECTED' || status === 'CANCELLED' || status === 'CONVERTED') && (
        <div className="field" style={{ gridColumn: '1 / -1' }}>
          <label htmlFor="qt-reason">{L('السبب (للرفض أو الإلغاء)', 'Reason (for rejection or cancellation)')}</label>
          <input id="qt-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </div>
      )}
      <div className="adm-filter-actions">
        {canManage && status === 'DRAFT' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('send')}>{L('إرسال للعميل', 'Mark as sent')}</button>}
        {canManage && status === 'SENT' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('accept')}>{L('تسجيل القبول', 'Record acceptance')}</button>}
        {canManage && status === 'SENT' && <button type="button" className="btn" disabled={busy || reason.trim().length < 3} onClick={() => act('reject')}>{L('تسجيل الرفض', 'Record rejection')}</button>}
        {canManage && ['DRAFT', 'SENT', 'ACCEPTED'].includes(status) && <button type="button" className="btn" disabled={busy || reason.trim().length < 3} onClick={() => act('cancel')}>{L('إلغاء', 'Cancel quotation')}</button>}
        {canManage && <button type="button" className="btn" disabled={busy} onClick={duplicate}>{L('نسخ كعرض جديد', 'Duplicate as new')}</button>}
      </div>
      {canConvert && status === 'ACCEPTED' && (
        <div className="adm-filters" style={{ gridColumn: '1 / -1' }}>
          <div className="field">
            <label htmlFor="qt-address">{L('عنوان التسليم', 'Delivery address')}</label>
            <select id="qt-address" value={addressId} onChange={(e) => setAddressId(e.target.value)}>
              {addresses.map((a) => (
                <option key={a.id} value={a.id}>{a.label} — {a.detail}</option>
              ))}
            </select>
          </div>
          <div className="adm-filter-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !addressId} onClick={convert}>{L('تحويل إلى أمر بيع', 'Convert to sales order')}</button>
          </div>
        </div>
      )}
      {msg && (
        <div role={msg.tone === 'err' ? 'alert' : 'status'} className={msg.tone === 'err' ? 'adm-empty' : undefined} style={{ gridColumn: '1 / -1' }}>
          {msg.text}
        </div>
      )}
    </div>
  );
}
