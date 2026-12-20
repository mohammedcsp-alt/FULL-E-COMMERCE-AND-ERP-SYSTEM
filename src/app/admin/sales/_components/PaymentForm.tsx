'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, newIdempotencyKey } from '@/lib/client-api';

/** Records a cash or bank-transfer payment and allocates it to the order's invoice. Amounts are whole IQD. */
export function PaymentForm({ orderId, invoiceId, openAmount, locale }: { orderId: string; invoiceId: string; openAmount: string; locale: 'ar' | 'en' }) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [method, setMethod] = useState<'CASH' | 'BANK_TRANSFER'>('CASH');
  const [amount, setAmount] = useState('');
  const [allocate, setAllocate] = useState('');
  const [bankReference, setBankReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await api<{ id: string }>('/api/v1/sales/payments', {
      method: 'POST',
      body: {
        orderId,
        method,
        amount: amount.trim(),
        bankReference: method === 'BANK_TRANSFER' ? bankReference.trim() : undefined,
        allocations: allocate.trim() ? [{ invoiceId, amount: allocate.trim() }] : [],
      },
      idempotencyKey: newIdempotencyKey(),
    });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    router.push(`/admin/sales/payments/${res.data.id}`);
  }

  return (
    <form onSubmit={submit} className="adm-filters" aria-label={L('تسجيل دفعة', 'Record payment')}>
      <div className="field">
        <label htmlFor="pay-method">{L('الطريقة', 'Method')}</label>
        <select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value as 'CASH' | 'BANK_TRANSFER')}>
          <option value="CASH">{L('نقداً', 'Cash')}</option>
          <option value="BANK_TRANSFER">{L('حوالة بنكية', 'Bank transfer')}</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="pay-amount">{L('المبلغ المستلم (د.ع)', 'Amount received (IQD)')}</label>
        <input id="pay-amount" inputMode="numeric" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} required />
      </div>
      <div className="field">
        <label htmlFor="pay-alloc">{L('يُخصَّص للفاتورة (المتبقي ' + openAmount + ')', 'Allocate to invoice (open ' + openAmount + ')')}</label>
        <input id="pay-alloc" inputMode="numeric" dir="ltr" value={allocate} onChange={(e) => setAllocate(e.target.value)} placeholder="0" />
      </div>
      {method === 'BANK_TRANSFER' && (
        <div className="field">
          <label htmlFor="pay-ref">{L('مرجع الحوالة', 'Bank reference')}</label>
          <input id="pay-ref" dir="ltr" value={bankReference} onChange={(e) => setBankReference(e.target.value)} minLength={3} maxLength={80} required />
        </div>
      )}
      {error && <div role="alert" className="adm-empty" style={{ gridColumn: '1 / -1' }}>{error}</div>}
      <div className="adm-filter-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? L('جارٍ الحفظ…', 'Saving…') : L('تسجيل الدفعة', 'Record payment')}</button>
      </div>
    </form>
  );
}
