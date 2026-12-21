'use client';

import { useState } from 'react';
import { ApiForm } from '@/components/forms';

type Labels = Record<string, string>;

/** Shows recovery codes once. They are not retrievable after this view is left. */
function RecoveryCodeList({ codes, heading, note }: { codes: string[]; heading: string; note: string }) {
  return (
    <div className="stack" role="status">
      <p><strong>{heading}</strong></p>
      <p className="muted">{note}</p>
      <ul dir="ltr" style={{ fontFamily: 'monospace', columns: 2, listStyle: 'none', padding: 0 }}>
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
    </div>
  );
}

/** Activates a pending authenticator; on success the new recovery codes are displayed once. */
export function ActivateMfaForm({ labels }: { labels: Labels }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <div className="stack">
      <ApiForm
        endpoint="/api/v1/account/mfa/confirm"
        submitLabel={labels.submit}
        busyLabel={labels.busy}
        successMessage={labels.success}
        fields={[{ name: 'code', label: labels.code, required: true, dir: 'ltr', autoComplete: 'one-time-code' }]}
        onSuccess={(data) => setCodes((data as { recoveryCodes?: string[] })?.recoveryCodes ?? null)}
      />
      {codes && <RecoveryCodeList codes={codes} heading={labels.codesHeading} note={labels.codesNote} />}
    </div>
  );
}

/** Replaces every unused recovery code. The new set is displayed once. */
export function RegenerateRecoveryForm({ labels }: { labels: Labels }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <div className="stack">
      <ApiForm
        endpoint="/api/v1/account/mfa/recovery-codes"
        submitLabel={labels.submit}
        busyLabel={labels.busy}
        successMessage={labels.success}
        fields={[
          { name: 'password', label: labels.password, type: 'password', required: true, autoComplete: 'current-password' },
          { name: 'code', label: labels.code, required: true, dir: 'ltr', autoComplete: 'one-time-code' },
        ]}
        onSuccess={(data) => setCodes((data as { recoveryCodes?: string[] })?.recoveryCodes ?? null)}
      />
      {codes && <RecoveryCodeList codes={codes} heading={labels.codesHeading} note={labels.codesNote} />}
    </div>
  );
}
