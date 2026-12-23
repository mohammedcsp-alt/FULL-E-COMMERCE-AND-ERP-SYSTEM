'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client-api';

export type InternalNote = { id: string; body: string; createdAt: string | Date; authorPhone: string };
export type TimelineEntry = { action: string; occurredAt: string | Date; actorPhone: string | null; reason: string | null };

const ACTION_LABELS: Record<string, [string, string]> = {
  'quotation.create': ['تم إنشاء عرض السعر', 'Quotation created'],
  'quotation.update': ['تم تحديث المسودة', 'Draft updated'],
  'quotation.send': ['تم إصدار عرض السعر', 'Quotation issued'],
  'quotation.accept': ['تم تسجيل القبول', 'Acceptance recorded'],
  'quotation.reject': ['تم تسجيل الرفض', 'Rejection recorded'],
  'quotation.cancel': ['تم الإلغاء', 'Cancelled'],
  'quotation.archive': ['نُقل إلى المهملات', 'Moved to trash'],
  'quotation.restore': ['استُعيد من المهملات', 'Restored from trash'],
  'quotation.duplicate': ['نسخة جديدة', 'Duplicated'],
  'quotation.note': ['ملاحظة داخلية', 'Internal note'],
  'quotation.converted': ['تم التحويل إلى أمر بيع', 'Converted to sales order'],
  'quotation.discount_override.approved': ['اعتماد خصم استثنائي', 'Discount override approved'],
};

/** Notes and audit history of one quotation. Before the draft is saved there is nothing to track yet. */
export function QuotationTimeline({
  locale,
  quotationId,
  notes,
  timeline,
  canManage,
}: {
  locale: 'ar' | 'en';
  quotationId: string | null;
  notes: InternalNote[];
  timeline: TimelineEntry[];
  canManage: boolean;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [tab, setTab] = useState<'all' | 'notes' | 'log'>('all');
  const [body, setBody] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function addNote() {
    if (!quotationId || body.trim().length === 0) return;
    setBusy(true);
    setMsg(null);
    const res = await api(`/api/v1/sales/quotations/${quotationId}/notes`, { method: 'POST', body: { body: body.trim() } });
    setBusy(false);
    if (!res.ok) return setMsg(res.message);
    setBody('');
    router.refresh();
  }

  const label = (action: string) => {
    const pair = ACTION_LABELS[action];
    return pair ? (locale === 'ar' ? pair[0] : pair[1]) : action;
  };
  const when = (iso: string | Date) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Baghdad', hour12: false });

  return (
    <aside className="qt-timeline" aria-label={L('الخط الزمني', 'Timeline')}>
      <div className="qt-timeline-head">
        <h3>{L('الخط الزمني', 'Timeline')}</h3>
        <div className="qt-tabs" role="tablist">
          {(['all', 'notes', 'log'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`qt-chip${tab === t ? ' is-on' : ''}`} onClick={() => setTab(t)}>
              {t === 'all' ? L('الكل', 'All') : t === 'notes' ? L('الملاحظات', 'Notes') : L('السجل', 'Log')}
            </button>
          ))}
        </div>
      </div>
      {!quotationId ? (
        <p className="muted">{L('جارٍ إنشاء سجل جديد… احفظ السجل لبدء تتبع الملاحظات والسجل.', 'New record. Save to start tracking notes and history.')}</p>
      ) : (
        <>
          {canManage && (tab === 'all' || tab === 'notes') && (
            <div className="qt-note-compose">
              <label htmlFor="qt-note-body">{L('تسجيل ملاحظة داخلية', 'Log an internal note')}</label>
              <textarea id="qt-note-body" value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} rows={3} />
              {msg && <div role="alert" className="adm-empty">{msg}</div>}
              <button type="button" className="btn" disabled={busy || body.trim().length === 0} onClick={addNote}>{L('إضافة ملاحظة', 'Add note')}</button>
            </div>
          )}
          <ul className="qt-events">
            {(tab === 'all' || tab === 'notes') &&
              notes.map((n) => (
                <li key={n.id} className="qt-event">
                  <span className="qt-avatar" aria-hidden="true">{n.authorPhone.slice(-2)}</span>
                  <div>
                    <div className="qt-event-title">{L('ملاحظة', 'Note')} · <span className="code">{n.authorPhone}</span></div>
                    <div>{n.body}</div>
                    <div className="qt-sub code">{when(n.createdAt)}</div>
                  </div>
                </li>
              ))}
            {(tab === 'all' || tab === 'log') &&
              timeline.map((e, i) => (
                <li key={`${e.action}-${i}`} className="qt-event">
                  <span className="qt-avatar" aria-hidden="true">•</span>
                  <div>
                    <div className="qt-event-title">{label(e.action)}{e.actorPhone && <> · <span className="code">{e.actorPhone}</span></>}</div>
                    {e.reason && <div className="qt-sub">{e.reason}</div>}
                    <div className="qt-sub code">{when(e.occurredAt)}</div>
                  </div>
                </li>
              ))}
          </ul>
        </>
      )}
    </aside>
  );
}
