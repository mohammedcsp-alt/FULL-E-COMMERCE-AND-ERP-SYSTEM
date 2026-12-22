'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/client-api';
import type { CustomerLabels } from './labels';
import type { Option } from './model';

type Contact = { name: string; phone: string; email: string; isPrimary: boolean };

function statusLabel(status: string | null, labels: CustomerLabels): string {
  switch (status) {
    case 'ACTIVE':
      return labels.statusActive;
    case 'APPROVAL_PENDING':
      return labels.statusApprovalPending;
    case 'REGISTERED':
      return labels.statusRegistered;
    default:
      return status ?? '';
  }
}

type FormValues = {
  phone: string;
  displayName: string;
  status: 'REGISTERED' | 'APPROVAL_PENDING' | 'ACTIVE';
  priceLevelId: string;
  categoryId: string;
  reference: string;
  countryCode: string;
  governorateId: string;
  companyPhone1: string;
  companyPhone2: string;
  companyEmail: string;
  addressLine: string;
  latitude: string;
  longitude: string;
  notes: string;
  contacts: Contact[];
};

const EMPTY: FormValues = {
  phone: '',
  displayName: '',
  status: 'REGISTERED',
  priceLevelId: '',
  categoryId: '',
  reference: '',
  countryCode: 'IQ',
  governorateId: '',
  companyPhone1: '',
  companyPhone2: '',
  companyEmail: '',
  addressLine: '',
  latitude: '',
  longitude: '',
  notes: '',
  contacts: [],
};

const MAX_CONTACTS = 20;

/** Parses "name,phone,email" lines (header optional). Quoted commas are not supported. */
function parseContactCsv(text: string): Contact[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] && /^name\b/i.test(lines[0])) lines.shift();
  return lines.map((line) => {
    const [name = '', phone = '', email = ''] = line.split(',').map((c) => c.trim());
    return { name, phone, email, isPrimary: false };
  });
}

export function CustomerForm({
  mode,
  customerId,
  labels,
  categories,
  governorates,
  priceLevels,
  approve,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit';
  customerId?: string;
  labels: CustomerLabels;
  categories: Option[];
  governorates: Option[];
  priceLevels: Option[];
  approve: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [loading, setLoading] = useState(mode === 'edit');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<number | null>(null);
  const [editStatus, setEditStatus] = useState<string | null>(null);
  const [editPriceLevel, setEditPriceLevel] = useState<string | null>(null);
  const [editDeleted, setEditDeleted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [contactNotice, setContactNotice] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  useEffect(() => {
    if (mode !== 'edit' || !customerId) return;
    let cancelled = false;
    (async () => {
      const res = await api<Record<string, unknown>>(`/api/v1/admin/customers/${customerId}/profile`);
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setLoadError(res.message || labels.genericError);
        return;
      }
      const d = res.data as {
        phone: string; displayName: string; status: string; customerCode: number | null; deletedAt: string | null;
        reference: string; categoryId: string; countryCode: string; governorateId: string; companyPhone1: string; companyPhone2: string;
        companyEmail: string; addressLine: string; latitude: number | null; longitude: number | null; notes: string;
        priceLevel: { code: string; name: string } | null; contacts: Contact[];
      };
      setCode(d.customerCode);
      setEditStatus(d.status);
      setEditPriceLevel(d.priceLevel ? `${d.priceLevel.code} — ${d.priceLevel.name}` : null);
      setEditDeleted(Boolean(d.deletedAt));
      setValues({
        ...EMPTY,
        phone: d.phone,
        displayName: d.displayName,
        reference: d.reference,
        categoryId: d.categoryId,
        countryCode: d.countryCode,
        governorateId: d.governorateId,
        companyPhone1: d.companyPhone1,
        companyPhone2: d.companyPhone2,
        companyEmail: d.companyEmail,
        addressLine: d.addressLine,
        latitude: d.latitude === null ? '' : String(d.latitude),
        longitude: d.longitude === null ? '' : String(d.longitude),
        notes: d.notes,
        contacts: d.contacts,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, customerId, labels.genericError]);

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => setValues((v) => ({ ...v, [key]: value }));

  function updateContact(index: number, patch: Partial<Contact>) {
    setValues((v) => ({
      ...v,
      contacts: v.contacts.map((c, i) => {
        if (i !== index) return patch.isPrimary ? { ...c, isPrimary: false } : c;
        return { ...c, ...patch };
      }),
    }));
  }

  function addContact(extra?: Contact[]) {
    setValues((v) => {
      const room = MAX_CONTACTS - v.contacts.length;
      const next = (extra ?? [{ name: '', phone: '', email: '', isPrimary: v.contacts.length === 0 }]).slice(0, Math.max(0, room));
      return { ...v, contacts: [...v.contacts, ...next] };
    });
  }

  function removeContact(index: number) {
    setValues((v) => ({ ...v, contacts: v.contacts.filter((_, i) => i !== index) }));
  }

  async function importContacts(file: File) {
    const text = await file.text();
    const parsed = parseContactCsv(text).filter((c) => c.name);
    if (parsed.length === 0) {
      setContactNotice(labels.contactImportEmpty);
      return;
    }
    const room = MAX_CONTACTS - values.contacts.length;
    addContact(parsed);
    setContactNotice(parsed.length > room ? labels.contactLimit : null);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const contacts = values.contacts.filter((c) => c.name.trim() || c.phone.trim() || c.email.trim());
    const fields = {
      displayName: values.displayName,
      reference: values.reference,
      categoryId: values.categoryId,
      countryCode: values.countryCode,
      governorateId: values.governorateId,
      companyPhone1: values.companyPhone1,
      companyPhone2: values.companyPhone2,
      companyEmail: values.companyEmail,
      addressLine: values.addressLine,
      latitude: values.latitude,
      longitude: values.longitude,
      notes: values.notes,
      contacts,
    };
    const res =
      mode === 'create'
        ? await api<{ id: string }>('/api/v1/admin/customers', {
            method: 'POST',
            body: { ...fields, phone: values.phone, status: values.status, priceLevelId: values.priceLevelId },
          })
        : await api<{ id: string }>(`/api/v1/admin/customers/${customerId}/profile`, { method: 'PATCH', body: fields });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || labels.genericError);
      return;
    }
    onSaved();
  }

  const isEdit = mode === 'edit';
  const activeNeedsLevel = !isEdit && values.status === 'ACTIVE' && !values.priceLevelId;
  const canActivate = approve || values.status !== 'ACTIVE';

  return (
    <div className="cust-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="cust-dialog" role="dialog" aria-modal="true" aria-labelledby="cust-form-title">
        <div className="cust-dialog-head">
          <h2 id="cust-form-title">{isEdit ? labels.formTitleEdit : labels.formTitleNew}</h2>
          <button type="button" className="btn btn-small" onClick={onClose} disabled={busy}>
            {labels.close}
          </button>
        </div>

        {loading ? <div className="cust-dialog-body wide">{labels.loading}</div> : null}
        {loadError ? <div className="cust-dialog-body wide"><div className="alert alert-error" role="alert">{loadError}</div></div> : null}

        {!loading && !loadError ? (
          <form onSubmit={onSubmit} noValidate>
            <div className="cust-dialog-body">
              {error ? <div className="alert alert-error cust-error wide" role="alert">{error}</div> : null}
              {editDeleted ? <div className="alert alert-warn cust-error wide" role="status">{labels.inDeletedView}</div> : null}

              <div className="field">
                <label>{labels.customerCode}</label>
                <input value={code ?? ''} placeholder={labels.codeAuto} readOnly disabled aria-describedby="cust-code-help" />
                <div id="cust-code-help" className="field-help">{labels.codeAuto}</div>
              </div>

              <div className="field">
                <label htmlFor="cust-phone">{labels.fieldLoginPhone} *</label>
                <input id="cust-phone" dir="ltr" inputMode="tel" value={values.phone} disabled={isEdit} onChange={(e) => set('phone', e.target.value)} placeholder="07XXXXXXXXX" />
                <div className="field-help">{labels.fieldLoginPhoneHelp}</div>
              </div>

              <div className="field">
                <label htmlFor="cust-name">{labels.fieldName} *</label>
                <input id="cust-name" required minLength={2} maxLength={120} value={values.displayName} onChange={(e) => set('displayName', e.target.value)} />
              </div>

              <div className="field">
                <label htmlFor="cust-status">{labels.fieldStatus}</label>
                {isEdit ? (
                  <>
                    <input id="cust-status" value={statusLabel(editStatus, labels)} disabled readOnly />
                    <div className="field-help">{labels.statusHelpEdit}</div>
                  </>
                ) : (
                  <>
                    <select id="cust-status" value={values.status} onChange={(e) => set('status', e.target.value as FormValues['status'])}>
                      <option value="ACTIVE">{labels.statusActive}</option>
                      <option value="APPROVAL_PENDING">{labels.statusApprovalPending}</option>
                      <option value="REGISTERED">{labels.statusRegistered}</option>
                    </select>
                    {values.status === 'ACTIVE' && !canActivate ? <div className="field-error">{labels.statusNeedsApprove}</div> : null}
                    {activeNeedsLevel ? <div className="field-error">{labels.statusActiveNeedsLevel}</div> : null}
                  </>
                )}
              </div>

              <div className="field">
                <label htmlFor="cust-category">{labels.fieldCategory}</label>
                <select id="cust-category" value={values.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                  <option value="">{labels.none}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="cust-pricelist">{labels.fieldPriceList}</label>
                {isEdit ? (
                  <>
                    <input id="cust-pricelist" value={editPriceLevel ?? labels.none} disabled readOnly />
                    <div className="field-help">{labels.priceListHelpEdit}</div>
                  </>
                ) : (
                  <select id="cust-pricelist" value={values.priceLevelId} onChange={(e) => set('priceLevelId', e.target.value)}>
                    <option value="">{labels.none}</option>
                    {priceLevels.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                )}
              </div>

              <div className="field">
                <label htmlFor="cust-reference">{labels.fieldReference}</label>
                <input id="cust-reference" maxLength={80} value={values.reference} onChange={(e) => set('reference', e.target.value)} />
                <div className="field-help">{labels.referenceHelp}</div>
              </div>

              <div className="field">
                <label htmlFor="cust-country">{labels.fieldCountry}</label>
                <select id="cust-country" value={values.countryCode} onChange={(e) => set('countryCode', e.target.value)}>
                  <option value="IQ">{labels.countryIraq}</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="cust-city">{labels.fieldCity}</label>
                <select id="cust-city" value={values.governorateId} onChange={(e) => set('governorateId', e.target.value)}>
                  <option value="">{labels.none}</option>
                  {governorates.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="cust-cphone1">{labels.fieldCompanyPhone1}</label>
                <input id="cust-cphone1" dir="ltr" inputMode="tel" value={values.companyPhone1} onChange={(e) => set('companyPhone1', e.target.value)} />
              </div>

              <div className="field">
                <label htmlFor="cust-cphone2">{labels.fieldCompanyPhone2}</label>
                <input id="cust-cphone2" dir="ltr" inputMode="tel" value={values.companyPhone2} onChange={(e) => set('companyPhone2', e.target.value)} />
              </div>

              <div className="field">
                <label htmlFor="cust-cemail">{labels.fieldCompanyEmail}</label>
                <input id="cust-cemail" type="email" dir="ltr" value={values.companyEmail} onChange={(e) => set('companyEmail', e.target.value)} />
              </div>

              <div className="field">
                <label htmlFor="cust-address">{labels.fieldAddress}</label>
                <input id="cust-address" maxLength={500} value={values.addressLine} onChange={(e) => set('addressLine', e.target.value)} />
              </div>

              <div className="field">
                <label htmlFor="cust-lat">{labels.fieldLatitude}</label>
                <input id="cust-lat" dir="ltr" inputMode="decimal" placeholder="33.3333" value={values.latitude} onChange={(e) => set('latitude', e.target.value)} />
              </div>

              <div className="field">
                <label htmlFor="cust-lng">{labels.fieldLongitude}</label>
                <input id="cust-lng" dir="ltr" inputMode="decimal" placeholder="44.4444" value={values.longitude} onChange={(e) => set('longitude', e.target.value)} />
              </div>

              <div className="field wide">
                <label htmlFor="cust-notes">{labels.fieldNotes}</label>
                <textarea id="cust-notes" maxLength={1000} value={values.notes} onChange={(e) => set('notes', e.target.value)} />
              </div>

              <div className="field wide">
                <div className="cust-section-head" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <strong>{labels.contactsTitle}</strong>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-small" onClick={() => addContact()} disabled={values.contacts.length >= MAX_CONTACTS}>
                      + {labels.addContact}
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => fileRef.current?.click()} title={labels.importContactsHelp}>
                      {labels.importContacts}
                    </button>
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".csv,text/csv"
                      hidden
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void importContacts(f);
                      }}
                    />
                  </div>
                </div>
                <div className="field-help">{labels.contactsHelp}</div>
                {contactNotice ? <div className="field-help">{contactNotice}</div> : null}

                {values.contacts.length === 0 ? (
                  <div className="cust-empty" style={{ marginBlockStart: 8 }}>{labels.noContacts}</div>
                ) : (
                  <div className="cust-contact-list" style={{ marginBlockStart: 8 }}>
                    {values.contacts.map((c, i) => (
                      <div className="cust-contact-row" key={i}>
                        <input aria-label={labels.contactName} placeholder={labels.contactName} value={c.name} maxLength={120} onChange={(e) => updateContact(i, { name: e.target.value })} />
                        <input aria-label={labels.contactPhone} placeholder={labels.contactPhone} dir="ltr" value={c.phone} onChange={(e) => updateContact(i, { phone: e.target.value })} />
                        <input aria-label={labels.contactEmail} placeholder={labels.contactEmail} dir="ltr" value={c.email} onChange={(e) => updateContact(i, { email: e.target.value })} />
                        <label className="cust-primary-toggle">
                          <input type="radio" name="primary-contact" checked={c.isPrimary} onChange={() => updateContact(i, { isPrimary: true })} />
                          {labels.contactPrimary}
                        </label>
                        <button type="button" className="btn btn-small" onClick={() => removeContact(i)}>
                          {labels.contactRemove}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="cust-dialog-foot">
              <span className="field-help">{labels.priceListNote}</span>
              <div className="cust-actions">
                <button type="button" className="btn" onClick={onClose} disabled={busy}>
                  {labels.cancel}
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy || activeNeedsLevel || !canActivate}>
                  {busy ? labels.saving : labels.save}
                </button>
              </div>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
