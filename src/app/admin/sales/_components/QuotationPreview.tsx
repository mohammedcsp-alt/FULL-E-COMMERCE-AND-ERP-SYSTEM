'use client';

import Link from 'next/link';

type Props = {
  html: string;
  title: string;
  lang: 'ar' | 'en';
  pdfHref: string;
  xlsxHref: string;
  backHref: string;
  otherLangHref: string;
};

/** Preview of the customer-facing quotation. The document is shown via srcDoc (the app sends X-Frame-Options: DENY for URL frames). */
export function QuotationPreview({ html, title, lang, pdfHref, xlsxHref, backHref, otherLangHref }: Props) {
  const L = (ar: string, en: string) => (lang === 'ar' ? ar : en);
  return (
    <div className="ops ops-quotations" style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100vh', padding: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <strong>{title}</strong>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link className="btn" href={otherLangHref}>{L('English', 'العربية')}</Link>
          <button
            type="button"
            className="btn"
            onClick={() => {
              const frame = document.getElementById('qt-preview-frame') as HTMLIFrameElement | null;
              frame?.contentWindow?.focus();
              frame?.contentWindow?.print();
            }}
          >
            {L('طباعة', 'Print')}
          </button>
          <a className="btn" href={pdfHref}>{L('تنزيل PDF', 'Download PDF')}</a>
          <a className="btn" href={xlsxHref}>{L('تصدير Excel', 'Export Excel')}</a>
          <Link className="btn" href={backHref}>{L('رجوع', 'Back')}</Link>
        </div>
      </div>
      <iframe
        id="qt-preview-frame"
        title={title}
        srcDoc={html}
        sandbox="allow-same-origin allow-modals"
        style={{ flex: 1, width: '100%', border: '1px solid var(--c-border, #d9dee7)', borderRadius: 8, background: '#fff' }}
      />
    </div>
  );
}
