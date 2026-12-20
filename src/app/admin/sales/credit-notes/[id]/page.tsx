import Link from 'next/link';
import { PageHeader, Money, Badge, Card, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getCreditNote } from '@/modules/sales/credit-notes';
import { CreditNoteActions } from '../../_components/CreditNoteActions';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function CreditNoteDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.CREDIT_NOTE_VIEW, `/admin/sales/credit-notes/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد إشعار بهذا المعرّف.', 'No credit note with this identifier.')} />;
  let n;
  try {
    n = await getCreditNote(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد إشعار بهذا المعرّف.', 'No credit note with this identifier.')} />;
    throw e;
  }
  const canSubmit = user.permissions.has(PERMISSIONS.CREDIT_NOTE_MANAGE);
  // The maker never sees approve/reject for their own note (the server enforces this too).
  const canDecide = user.permissions.has(PERMISSIONS.APPROVAL_DECIDE) && user.id !== n.makerId;
  return (
    <div className="ops">
      <PageHeader
        title={`${L('إشعار دائن', 'Credit note')} ${n.creditNoteNumber}`}
        subtitle={`${L('الفاتورة', 'Invoice')} ${n.invoice.invoiceNumber} · ${L('الطلب', 'Order')} ${n.orderNumber}`}
        actions={<Link className="btn" href="/admin/sales/credit-notes">{L('العودة', 'Back')}</Link>}
      />
      <div className="ops-grid">
        <Card title={L('الإشعار', 'Credit note')}>
          <dl className="ops-dl">
            <dt>{L('الحالة', 'Status')}</dt>
            <dd><Badge tone={n.status === 'POSTED' ? 'ok' : n.status === 'REJECTED' ? 'danger' : 'warn'}>{n.status.replace(/_/g, ' ')}</Badge></dd>
            <dt>{L('المبلغ', 'Amount')}</dt>
            <dd><strong><Money value={n.amount} locale={locale} /></strong> {n.currency}</dd>
            <dt>{L('السبب', 'Reason')}</dt>
            <dd>{n.reason}</dd>
            <dt>{L('العميل', 'Customer')}</dt>
            <dd className="code">{n.customerPhone}</dd>
            <dt>{L('أُنشئ', 'Created')}</dt>
            <dd>{formatDateTime(n.createdAt, locale)}</dd>
            {n.postedAt && (<><dt>{L('رُحّل', 'Posted')}</dt><dd>{formatDateTime(n.postedAt, locale)}</dd></>)}
          </dl>
        </Card>
        <Card title={L('الاعتماد', 'Approval')}>
          {n.approval ? (
            <dl className="ops-dl">
              <dt>{L('الحالة', 'Status')}</dt>
              <dd>{n.approval.status}</dd>
              <dt>{L('القرار', 'Decision')}</dt>
              <dd>{n.approval.decisionReason ?? '—'}</dd>
              <dt>{L('تاريخ القرار', 'Decided')}</dt>
              <dd>{n.approval.decidedAt ? formatDateTime(n.approval.decidedAt, locale) : '—'}</dd>
            </dl>
          ) : (
            <EmptyState>{L('لم يُرسل للاعتماد بعد.', 'Not submitted for approval yet.')}</EmptyState>
          )}
          <CreditNoteActions
            noteId={n.id}
            status={n.status}
            approvalRequestId={n.approval?.id ?? null}
            canSubmit={canSubmit && user.id === n.makerId}
            canDecide={canDecide}
            locale={locale}
          />
        </Card>
      </div>
      <Card title={L('البنود', 'Lines')}>
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرمز', 'SKU')}</th>
                <th>{L('الصنف', 'Item')}</th>
                <th className="num">{L('الكمية', 'Qty')}</th>
                <th className="num">{L('المبلغ', 'Amount')}</th>
              </tr>
            </thead>
            <tbody>
              {n.lines.map((l) => (
                <tr key={l.sku}>
                  <td className="code">{l.sku}</td>
                  <td>{l.title}</td>
                  <td className="num">{l.qty}</td>
                  <td className="num"><Money value={l.amount} locale={locale} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
