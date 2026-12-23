'use client';

import { useState } from 'react';

/** Shows an identifier with a copy button. */
export function CopyValue({ value, label, locale }: { value: string; label: string; locale: 'ar' | 'en' }) {
  const [done, setDone] = useState(false);
  return (
    <span className="qt-copy">
      <span className="code">{value}</span>
      <button
        type="button"
        className="btn btn-small"
        aria-label={label}
        onClick={async () => {
          await navigator.clipboard?.writeText(value).catch(() => undefined);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? (locale === 'ar' ? 'تم النسخ' : 'Copied') : locale === 'ar' ? 'نسخ' : 'Copy'}
      </button>
    </span>
  );
}
