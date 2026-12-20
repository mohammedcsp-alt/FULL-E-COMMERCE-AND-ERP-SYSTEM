'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/client-api';

export type SupplierFormValues = {
  nameAr: string;
  nameEn: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  country: string;
  defaultCurrency: string;
  paymentTermsDays: number;
  status?: 'ACTIVE' | 'INACTIVE';
};

export type SupplierFormLabels = Record<string, string>;

/** Create (no `supplierId`) or edit an existing supplier profile through the purchasing API. */
export function SupplierForm({
  supplierId,
  initial,
  currencies,
  labels,
  showStatus,
}: {
  supplierId?: string;
  initial: SupplierFormValues;
  currencies: readonly string[];
  labels: SupplierFormLabels;
  showStatus?: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState<SupplierFormValues>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof SupplierFormValues>(key: K, value: SupplierFormValues[K]) => setValues((v) => ({ ...v, [key]: value }));

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    const body = { ...values, paymentTermsDays: Number(values.paymentTermsDays) || 0 };
    const res = await api<{ id: string }>(supplierId ? `/api/v1/purchasing/suppliers/${supplierId}` : '/api/v1/purchasing/suppliers', {
      method: supplierId ? 'PATCH' : 'POST',
      body,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || labels.genericError);
      return;
    }
    if (supplierId) {
      setSaved(true);
      router.refresh();
    } else {
      router.push(`/admin/purchasing/suppliers/${res.data.id}`);
    }
  }

  return (
    <form onSubmit={onSubmit} className="adm-form" noValidate>
      {error ? <div className="alert alert-error" role="alert">{error}</div> : null}
      {saved ? <div className="alert alert-ok" role="status">{labels.saved}</div> : null}
      <div className="field">
        <label htmlFor="sup-name-en">{labels.nameEn} *</label>
        <input id="sup-name-en" required minLength={2} maxLength={255} value={values.nameEn} onChange={(e) => set('nameEn', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-name-ar">{labels.nameAr} *</label>
        <input id="sup-name-ar" dir="rtl" required minLength={2} maxLength={255} value={values.nameAr} onChange={(e) => set('nameAr', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-contact">{labels.contactName}</label>
        <input id="sup-contact" maxLength={160} value={values.contactName} onChange={(e) => set('contactName', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-phone">{labels.phone}</label>
        <input id="sup-phone" maxLength={40} value={values.phone} onChange={(e) => set('phone', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-email">{labels.email}</label>
        <input id="sup-email" type="email" maxLength={255} value={values.email} onChange={(e) => set('email', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-country">{labels.country}</label>
        <input id="sup-country" maxLength={80} value={values.country} onChange={(e) => set('country', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-address">{labels.address}</label>
        <input id="sup-address" maxLength={500} value={values.address} onChange={(e) => set('address', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sup-currency">{labels.defaultCurrency}</label>
        <select id="sup-currency" value={values.defaultCurrency} onChange={(e) => set('defaultCurrency', e.target.value)}>
          {currencies.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="sup-terms">{labels.paymentTermsDays}</label>
        <input id="sup-terms" type="number" min={0} max={365} step={1} value={values.paymentTermsDays} onChange={(e) => set('paymentTermsDays', Number(e.target.value))} />
      </div>
      {showStatus ? (
        <div className="field">
          <label htmlFor="sup-status">{labels.status}</label>
          <select id="sup-status" value={values.status ?? 'ACTIVE'} onChange={(e) => set('status', e.target.value as 'ACTIVE' | 'INACTIVE')}>
            <option value="ACTIVE">{labels.active}</option>
            <option value="INACTIVE">{labels.inactive}</option>
          </select>
        </div>
      ) : null}
      <div className="adm-form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>{supplierId ? labels.save : labels.create}</button>
      </div>
    </form>
  );
}
