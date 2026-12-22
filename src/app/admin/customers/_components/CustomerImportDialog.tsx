'use client';

import { useState } from 'react';
import { api } from '@/lib/client-api';
import { customerLabelFns, type CustomerLabels } from './labels';

const TEMPLATE = 'phone,name,reference,companyPhone1,companyPhone2,companyEmail,addressLine,notes\n07700000000,Example Customer,REF-1,07800000000,,,Baghdad,\n';

type ImportResult = {
  created: number;
  skipped: { line: number; phone: string; message: string }[];
  errors: { line: number; message: string }[];
};

export function CustomerImportDialog({
  labels,
  locale,
  onClose,
  onImported,
}: {
  labels: CustomerLabels;
  locale: 'ar' | 'en';
  onClose: () => void;
  onImported: () => void;
}) {
  const fns = customerLabelFns(locale);
  const [csv, setCsv] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  async function onFile(file: File) {
    setCsv(await file.text());
    setResult(null);
    setError(null);
  }

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    const res = await api<ImportResult>('/api/v1/admin/customers/import', { method: 'POST', body: { csv } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || labels.genericError);
      return;
    }
    const data = res.data;
    setResult(data);
    if (data.errors.length === 0 && data.created > 0) onImported();
  }

  const templateHref = `data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`;

  return (
    <div className="cust-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="cust-dialog" role="dialog" aria-modal="true" aria-labelledby="cust-import-title" style={{ inlineSize: 'min(640px, 100%)' }}>
        <div className="cust-dialog-head">
          <h2 id="cust-import-title">{labels.importTitle}</h2>
          <button type="button" className="btn btn-small" onClick={onClose} disabled={busy}>{labels.close}</button>
        </div>
        <div className="cust-dialog-body wide" style={{ display: 'block' }}>
          <p className="cust-csv-help">{labels.importHelp}</p>
          <p style={{ margin: '0 0 12px' }}>
            <a className="btn btn-small" href={templateHref} download="customers-template.csv">{labels.importTemplate}</a>
          </p>
          {error ? <div className="alert alert-error" role="alert">{error}</div> : null}
          <div className="field">
            <label htmlFor="cust-import-file">{labels.importFile}</label>
            <input id="cust-import-file" type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
          </div>
          <div className="field">
            <textarea aria-label={labels.importTitle} dir="ltr" style={{ minBlockSize: 140, inlineSize: '100%', fontFamily: 'ui-monospace, Menlo, Consolas, monospace' }} value={csv} onChange={(e) => { setCsv(e.target.value); setResult(null); }} />
          </div>
          {result ? (
            <div className={result.errors.length ? 'alert alert-error' : 'alert alert-ok'} role="status">
              <div>{fns.importDone(result.created)}</div>
              {result.skipped.length ? (
                <div style={{ marginBlockStart: 6 }}>
                  {labels.importSkipped} {result.skipped.map((s) => s.phone).join(', ')}
                </div>
              ) : null}
              {result.errors.length ? (
                <ul className="cust-csv-errors">
                  {result.errors.map((er) => (
                    <li key={`${er.line}-${er.message}`}>{fns.importRowError(er.line, er.message)}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="cust-dialog-foot">
          <span />
          <div className="cust-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>{labels.cancel}</button>
            <button type="button" className="btn btn-primary" onClick={run} disabled={busy || csv.trim() === ''}>
              {busy ? labels.saving : labels.importRun}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
