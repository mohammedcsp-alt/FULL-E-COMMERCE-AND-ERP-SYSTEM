'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/client-api';

/** Links an existing SKU (by its id) to this supplier with lead time and last known cost. */
export function SkuLinkForm({ supplierId, currencies, labels }: { supplierId: string; currencies: readonly string[]; labels: Record<string, string> }) {
  const router = useRouter();
  const [skuId, setSkuId] = useState('');
  const [supplierSkuCode, setSupplierSkuCode] = useState('');
  const [leadTimeDays, setLeadTimeDays] = useState(0);
  const [lastUnitCost, setLastUnitCost] = useState('');
  const [lastCurrency, setLastCurrency] = useState(currencies[0] ?? 'IQD');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api(`/api/v1/purchasing/suppliers/${supplierId}/sku-links`, {
      method: 'POST',
      body: {
        skuId,
        supplierSkuCode: supplierSkuCode || undefined,
        leadTimeDays: Number(leadTimeDays) || 0,
        lastUnitCost: lastUnitCost || undefined,
        lastCurrency: lastUnitCost ? lastCurrency : undefined,
      },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || labels.genericError);
      return;
    }
    setSkuId('');
    setSupplierSkuCode('');
    setLastUnitCost('');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="adm-form" noValidate>
      {error ? <div className="alert alert-error" role="alert">{error}</div> : null}
      <div className="field">
        <label htmlFor="link-sku">{labels.skuId} *</label>
        <input id="link-sku" required pattern="[0-9a-fA-F-]{36}" value={skuId} onChange={(e) => setSkuId(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="link-code">{labels.supplierSkuCode}</label>
        <input id="link-code" maxLength={80} value={supplierSkuCode} onChange={(e) => setSupplierSkuCode(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="link-lead">{labels.leadTimeDays}</label>
        <input id="link-lead" type="number" min={0} max={365} value={leadTimeDays} onChange={(e) => setLeadTimeDays(Number(e.target.value))} />
      </div>
      <div className="field">
        <label htmlFor="link-cost">{labels.lastUnitCost}</label>
        <input id="link-cost" inputMode="decimal" value={lastUnitCost} onChange={(e) => setLastUnitCost(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="link-cur">{labels.lastCurrency}</label>
        <select id="link-cur" value={lastCurrency} onChange={(e) => setLastCurrency(e.target.value)}>
          {currencies.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>
      <div className="adm-form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>{labels.linkSku}</button>
      </div>
    </form>
  );
}
