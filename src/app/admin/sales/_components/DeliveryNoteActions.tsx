'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client-api';

/** Stage actions for one delivery notification. Each action is one server call; the server re-checks every rule. */

type Row = { id: string; sku: string; title: string; requestedQty: number; preparedQty: number | null; countedQty: number | null; reservedQty: number; lineNote: string | null };
type Staff = { id: string; phone: string };

export function DeliveryNoteActions({ locale, id, status, archived, rows, assignee }: {
  locale: 'ar' | 'en';
  id: string;
  status: 'DRAFT' | 'PREPARATION' | 'COUNTING_PENDING' | 'COUNTING' | 'ISSUED' | 'CANCELLED';
  archived: boolean;
  rows: Row[];
  assignee: string | null;
}) {
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [assignee2, setAssignee2] = useState('');

  useEffect(() => {
    if (status === 'DRAFT' || status === 'PREPARATION') {
      void api<Staff[]>('/api/v1/sales/delivery-notes/staff').then((r) => { if (r.ok) setStaff(r.data); });
    }
  }, [status]);

  useEffect(() => {
    const init: Record<string, number> = {};
    for (const r of rows) init[r.id] = status === 'COUNTING' ? (r.countedQty ?? r.preparedQty ?? 0) : (r.preparedQty ?? 0);
    setQty(init);
  }, [rows, status]);

  async function run(label: string, fn: () => Promise<{ ok: boolean; message?: string }>) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fn();
      if (!res.ok) return setMsg({ kind: 'err', text: res.message ?? L('تعذر تنفيذ الإجراء.', 'Action failed.') });
      setMsg({ kind: 'ok', text: label });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const transition = (to: string, reason?: string | null, assigneeId?: string | null) =>
    api(`/api/v1/sales/delivery-notes/${id}/transition`, { method: 'POST', body: { to, reason: reason ?? null, assigneeId: assigneeId || null } });

  function saveQuantities(field: 'preparedQty' | 'countedQty') {
    return api(`/api/v1/sales/delivery-notes/${id}/quantities`, { method: 'PUT', body: { lines: rows.map((r) => ({ id: r.id, [field]: qty[r.id] ?? 0 })) } });
  }

  async function cancelIssued() {
    const reason = window.prompt(L('سبب الإلغاء (3 أحرف على الأقل)', 'Cancellation reason (at least 3 characters)'));
    if (!reason || reason.trim().length < 3) return setMsg({ kind: 'err', text: L('أدخل سبب الإلغاء.', 'Enter a cancellation reason.') });
    await run(L('تم إلغاء الإشعار وتحرير الكميات.', 'Notification cancelled and quantities released.'), async () => {
      const res = await api(`/api/v1/sales/delivery-notes/${id}/cancel`, { method: 'POST', body: { reason: reason.trim() } });
      return res.ok ? { ok: true } : { ok: false, message: res.message };
    });
  }

  async function issue() {
    // Decide from the quantities entered here, not from rows that may not have refreshed yet. The server re-checks.
    const partial = rows.some((r) => (qty[r.id] ?? r.countedQty ?? 0) < r.requestedQty);
    let reason: string | null = null;
    if (partial) {
      reason = window.prompt(L('سبب التسليم الجزئي (3 أحرف على الأقل)', 'Reason for partial delivery (at least 3 characters)'));
      if (!reason || reason.trim().length < 3) return setMsg({ kind: 'err', text: L('التسليم الجزئي يحتاج سبباً.', 'A partial delivery needs a reason.') });
    }
    await run(L('تم إصدار الإشعار.', 'Notification issued.'), async () => {
      const res = await transition('ISSUED', reason);
      return res.ok ? { ok: true } : { ok: false, message: res.message };
    });
  }

  async function trashToggle(toArchive: boolean) {
    await run(toArchive ? L('نُقل إلى المهملات.', 'Moved to trash.') : L('تمت الاستعادة.', 'Restored.'), async () => {
      const res = await api<{ changed: number; skipped: number }>('/api/v1/sales/delivery-notes/bulk', { method: 'POST', body: { ids: [id], action: toArchive ? 'trash' : 'restore' } });
      if (!res.ok) return { ok: false, message: res.message };
      return res.data.skipped ? { ok: false, message: L('لا يمكن تنفيذ هذا الإجراء في الحالة الحالية.', 'Not allowed in the current status.') } : { ok: true };
    });
  }

  const openStatus = status === 'DRAFT' || status === 'PREPARATION' || status === 'COUNTING_PENDING' || status === 'COUNTING';

  return (
    <section aria-label={L('إجراءات سير العمل', 'Workflow actions')} style={{ display: 'grid', gap: 12 }}>
      {msg && <div role={msg.kind === 'err' ? 'alert' : 'status'} className={msg.kind === 'err' ? 'qt-banner qt-danger' : 'qt-banner'}>{msg.text}</div>}

      {status === 'DRAFT' && (
        <div className="qt-filter-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <a className="btn" href={`/admin/sales/delivery-notes/${id}/edit`}>{L('تعديل', 'Edit')}</a>
          <label>{L('مسؤول التجهيز', 'Preparation owner')}
            <select value={assignee2} onChange={(e) => setAssignee2(e.target.value)}>
              <option value="">{L('— بدون تعيين —', '— unassigned —')}</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.phone}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(L('انتقل إلى مرحلة التجهيز.', 'Moved to preparation.'), async () => { const r = await transition('PREPARATION', null, assignee2); return r.ok ? { ok: true } : { ok: false, message: r.message }; })}>{L('مرحلة التجهيز', 'Preparation stage')}</button>
        </div>
      )}

      {status === 'PREPARATION' && (
        <div className="qt-filter-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(L('تم حفظ الكميات المجهزة.', 'Prepared quantities saved.'), async () => { const r = await saveQuantities('preparedQty'); return r.ok ? { ok: true } : { ok: false, message: r.message }; })}>{L('حفظ الكميات المجهزة', 'Save prepared quantities')}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(L('انتقل إلى مرحلة الجرد.', 'Moved to counting.'), async () => { const r = await transition('COUNTING_PENDING'); return r.ok ? { ok: true } : { ok: false, message: r.message }; })}>{L('الى مرحلة الجرد', 'To counting')}</button>
        </div>
      )}

      {status === 'COUNTING_PENDING' && (
        <div className="qt-filter-actions" style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(L('بدأ الجرد.', 'Counting started.'), async () => { const r = await transition('COUNTING'); return r.ok ? { ok: true } : { ok: false, message: r.message }; })}>{L('بدء الجرد', 'Start counting')}</button>
        </div>
      )}

      {status === 'COUNTING' && (
        <div className="qt-filter-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(L('تم حفظ الكميات المعدودة.', 'Counted quantities saved.'), async () => { const r = await saveQuantities('countedQty'); return r.ok ? { ok: true } : { ok: false, message: r.message }; })}>{L('حفظ الكميات المعدودة', 'Save counted quantities')}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void issue()}>{L('صادر', 'Issue')}</button>
        </div>
      )}

      {status === 'ISSUED' && (
        <div className="qt-filter-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void cancelIssued()}>{L('إلغاء الإشعار', 'Cancel notification')}</button>
        </div>
      )}

      {openStatus && (
        <div className="qt-filter-actions" style={{ display: 'flex', gap: 8 }}>
          {archived
            ? <button type="button" className="btn" disabled={busy} onClick={() => void trashToggle(false)}>{L('استرجاع', 'Restore')}</button>
            : <button type="button" className="btn" style={{ color: '#f87171' }} disabled={busy} onClick={() => void trashToggle(true)}>{L('نقل إلى المهملات', 'Move to trash')}</button>}
        </div>
      )}

      {(status === 'PREPARATION' || status === 'COUNTING' || status === 'COUNTING_PENDING') && (
        <div className="qt-table-wrap" style={{ overflow: 'auto' }}>
          <table className="qt-table">
            <thead><tr><th>SKU</th><th>{L('المنتج', 'Product')}</th><th className="num">{L('المطلوب', 'Requested')}</th><th className="num">{L('المحجوز', 'Reserved')}</th><th className="num">{L('المجهّز', 'Prepared')}</th><th className="num">{L('المعدود', 'Counted')}</th><th className="num">{L('المتبقي للتسليم', 'Pending')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td dir="ltr">{r.sku}</td><td>{r.title}</td><td className="num">{r.requestedQty}</td><td className="num">{r.reservedQty}</td>
                  <td className="num">{status === 'PREPARATION' ? <input type="number" min={0} max={r.requestedQty} aria-label={`${L('مجهّز', 'Prepared')} ${r.sku}`} value={qty[r.id] ?? 0} style={{ width: 90 }} onChange={(e) => setQty({ ...qty, [r.id]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /> : (r.preparedQty ?? '—')}</td>
                  <td className="num">{status === 'COUNTING' ? <input type="number" min={0} max={r.preparedQty ?? r.requestedQty} aria-label={`${L('معدود', 'Counted')} ${r.sku}`} value={qty[r.id] ?? 0} style={{ width: 90 }} onChange={(e) => setQty({ ...qty, [r.id]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /> : (r.countedQty ?? '—')}</td>
                  <td className="num">{Math.max(0, r.requestedQty - (r.preparedQty ?? 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {assignee && <p className="qt-sub">{L('المسؤول الحالي', 'Current owner')}: <span dir="ltr">{assignee}</span></p>}
    </section>
  );
}
