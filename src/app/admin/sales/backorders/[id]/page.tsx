import Link from 'next/link';
import { PageHeader, Card, Badge } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { backorderHistory, getBackorder } from '@/modules/sales/backorders';
import { BackorderActions } from '../../_components/BackorderActions';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function BackorderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.BACKORDER_VIEW, `/admin/sales/backorders/${id}`);
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  const notFound = <NotFoundCard message={L('لا توجد طلبات مؤجلة بهذا المعرّف.', 'No backorder with this identifier.')} />;
  if (!isUuid(id)) return notFound;
  let b;
  try {
    b = await getBackorder(id);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return notFound;
    throw e;
  }
  const history = await backorderHistory(id);
  const label: Record<string, string> = {
    OPEN: L('مفتوح — بانتظار المخزون', 'Open — awaiting stock'),
    PARTIALLY_ALLOCATED: L('مخصّص جزئياً', 'Partially allocated'),
    ALLOCATED: L('مخصّص بالكامل', 'Fully allocated'),
    FULFILLED: L('مُسلَّم', 'Fulfilled'),
    CANCELLED: L('ملغى', 'Cancelled'),
  };
  return (
    <div className="ops">
      <PageHeader
        title={`${L('طلب مؤجل', 'Backorder')} ${b.backorderNumber}`}
        subtitle={`${L('الطلب', 'Order')} ${b.orderNumber} · ${b.sku} — ${b.skuName}`}
        actions={<Link className="btn" href="/admin/sales/backorders">{L('العودة للقائمة', 'Back to list')}</Link>}
      />
      <div className="adm-filters" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <Card title={L('الحالة', 'Status')}><Badge tone={b.status === 'FULFILLED' ? 'ok' : b.status === 'CANCELLED' ? 'neutral' : 'warn'}>{label[b.status]}</Badge></Card>
        <Card title={L('المطلوب', 'Requested')}><span className="num">{b.qtyRequested}</span></Card>
        <Card title={L('مخصّص / مُسلَّم', 'Allocated / Fulfilled')}><span className="num">{b.qtyAllocated} / {b.qtyFulfilled}</span></Card>
        <Card title={L('المتبقي / ملغى', 'Outstanding / Cancelled')}><span className="num">{b.outstanding} / {b.qtyCancelled}</span></Card>
      </div>
      <Card title={L('التفاصيل', 'Details')}>
        <dl>
          <dt>{L('السبب', 'Reason')}</dt><dd>{b.reason}</dd>
          {b.cancelReason && (<><dt>{L('سبب الإلغاء', 'Cancel reason')}</dt><dd>{b.cancelReason}</dd></>)}
          <dt>{L('الأولوية', 'Priority')}</dt><dd>{b.priority}</dd>
          <dt>{L('موافقة العميل على التسليم الجزئي', 'Customer consent for partial fulfilment')}</dt>
          <dd>{b.partialConsent ? `${L('نعم', 'Yes')} — ${formatDateTime(b.consentedAt, locale)}` : L('لا', 'No')}</dd>
          <dt>{L('أُنشئ', 'Created')}</dt><dd>{formatDateTime(b.createdAt, locale)}</dd>
        </dl>
        <BackorderActions
          backorderId={b.id}
          version={b.version}
          status={b.status}
          partialConsent={b.partialConsent}
          outstanding={b.outstanding}
          allocated={b.qtyAllocated}
          locale={locale}
          canManage={user.permissions.has(PERMISSIONS.BACKORDER_MANAGE)}
          canPrioritize={user.permissions.has(PERMISSIONS.BACKORDER_PRIORITIZE)}
          currentPriority={b.priority}
        />
      </Card>
      <Card title={L('سجل التدقيق', 'Audit history')}>
        {history.length === 0 ? (
          <p>{L('لا يوجد سجل.', 'No history.')}</p>
        ) : (
          <div className="table-wrap adm-table">
            <table>
              <thead>
                <tr>
                  <th>{L('الوقت', 'When')}</th>
                  <th>{L('الإجراء', 'Action')}</th>
                  <th>{L('التفاصيل', 'Details')}</th>
                  <th>{L('السبب', 'Reason')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{formatDateTime(h.occurredAt, locale)}</td>
                    <td className="code">{h.action}</td>
                    <td className="code" dir="ltr">{h.after ? JSON.stringify(h.after) : '—'}</td>
                    <td>{h.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
