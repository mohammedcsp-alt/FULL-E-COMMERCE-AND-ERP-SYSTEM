import Link from 'next/link';
import { PageHeader, Card, Badge } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { getReturn } from '@/modules/sales/returns';
import { ReturnActions } from '../../_components/ReturnActions';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function ReturnDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.RETURN_VIEW, `/admin/sales/returns/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد مرتجع بهذا المعرّف.', 'No return with this identifier.')} />;
  let r;
  try {
    r = await getReturn(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد مرتجع بهذا المعرّف.', 'No return with this identifier.')} />;
    throw e;
  }
  const label: Record<string, string> = {
    REQUESTED: L('بانتظار الاعتماد', 'Awaiting approval'), APPROVED: L('معتمد', 'Approved'), RECEIVED: L('مستلم', 'Received'),
    CLOSED: L('مغلق', 'Closed'), REJECTED: L('مرفوض', 'Rejected'), CANCELLED: L('ملغى', 'Cancelled'),
  };
  return (
    <div className="ops">
      <PageHeader
        title={`${L('مرتجع', 'Return')} ${r.returnNumber}`}
        subtitle={`${L('الطلب', 'Order')} ${r.order.orderNumber}`}
        actions={<Link className="btn" href="/admin/sales/returns">{L('العودة', 'Back')}</Link>}
      />
      <div className="ops-grid">
        <Card title={L('التفاصيل', 'Details')}>
          <dl className="ops-dl">
            <dt>{L('الحالة', 'Status')}</dt>
            <dd><Badge tone={r.status === 'CLOSED' ? 'ok' : 'warn'}>{label[r.status]}</Badge></dd>
            <dt>{L('السبب', 'Reason')}</dt>
            <dd>{r.reason}</dd>
            <dt>{L('قرار الاعتماد', 'Decision')}</dt>
            <dd>{r.decisionReason ?? '—'}</dd>
            <dt>{L('طُلب', 'Requested')}</dt>
            <dd>{formatDateTime(r.requestedAt, locale)}</dd>
            {r.receivedAt && (<><dt>{L('استُلم', 'Received')}</dt><dd>{formatDateTime(r.receivedAt, locale)}</dd></>)}
            {r.closedAt && (<><dt>{L('أُغلق', 'Closed')}</dt><dd>{formatDateTime(r.closedAt, locale)}</dd></>)}
            <dt>{L('إشعار دائن', 'Credit note')}</dt>
            <dd>{r.creditNote ? <Link href={`/admin/sales/credit-notes/${r.creditNote.id}`}>{r.creditNote.creditNoteNumber} ({r.creditNote.status})</Link> : '—'}</dd>
          </dl>
        </Card>
        <Card title={L('الإجراءات', 'Actions')}>
          <ReturnActions
            returnId={r.id}
            status={r.status}
            lines={r.lines}
            locale={locale}
            canManage={user.permissions.has(PERMISSIONS.RETURN_MANAGE)}
            canApprove={user.permissions.has(PERMISSIONS.RETURN_APPROVE)}
            isRequester={user.id === r.requestedById}
            canDraftCredit={user.permissions.has(PERMISSIONS.CREDIT_NOTE_MANAGE)}
            hasCredit={!!r.creditNote}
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
                <th className="num">{L('المطلوب', 'Requested')}</th>
                <th className="num">{L('المستلم', 'Received')}</th>
                <th>{L('التصرف', 'Disposition')}</th>
              </tr>
            </thead>
            <tbody>
              {r.lines.map((l) => (
                <tr key={l.id}>
                  <td className="code">{l.sku}</td>
                  <td>{l.title}</td>
                  <td className="num">{l.requestedQty}</td>
                  <td className="num">{l.receivedQty ?? '—'}</td>
                  <td>{l.disposition === 'RESTOCKED' ? L('أُعيد للمخزون', 'Restocked') : l.disposition === 'SCRAPPED' ? L('متلف (بدون إعادة)', 'Scrapped (not restocked)') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
