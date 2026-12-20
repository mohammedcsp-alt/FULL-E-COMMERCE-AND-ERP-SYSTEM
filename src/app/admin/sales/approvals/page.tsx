import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listPendingApprovals } from '@/modules/sales/approvals';
import { ApprovalDecisionForm } from '../_components/ApprovalDecisionForm';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const g = await gatePage(PERMISSIONS.APPROVAL_DECIDE, '/admin/sales/approvals');
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listPendingApprovals({ page, pageSize: PAGE_SIZE });
  const kindLabel: Record<string, string> = {
    CREDIT_NOTE_POST: L('نشر إشعار دائن', 'Post credit note'),
    PAYMENT_REVERSAL: L('عكس دفعة', 'Payment reversal'),
    FINANCIAL_ADJUSTMENT: L('تسوية مالية', 'Financial adjustment'),
    COURIER_SETTLEMENT: L('دفع رسوم شركة شحن', 'Courier fee payment'),
    DISCOUNT_OVERRIDE: L('تجاوز خصم', 'Discount override'),
    INVOICE_VOID: L('إلغاء فاتورة', 'Invoice void'),
  };
  return (
    <div className="ops">
      <PageHeader
        title={L('الاعتمادات المعلقة', 'Pending approvals')}
        subtitle={L('كل عملية مالية حساسة تحتاج اعتماد شخص ثانٍ مختلف عن صاحب الطلب.', 'Each sensitive financial change needs a second person, different from the maker.')}
      />
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد طلبات معلقة.', 'No pending requests.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('النوع', 'Type')}</th>
                <th>{L('الهدف', 'Subject')}</th>
                <th>{L('صاحب الطلب', 'Maker')}</th>
                <th>{L('السبب', 'Reason')}</th>
                <th>{L('أُنشئ', 'Created')}</th>
                <th>{L('القرار', 'Decision')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td><Badge tone="warn">{kindLabel[r.kind] ?? r.kind}</Badge></td>
                  <td className="code">{r.subjectType}: {r.subjectId.slice(0, 8)}</td>
                  <td>{r.makerName ?? '—'}{r.makerId === user.id ? ` (${L('أنت', 'you')})` : ''}</td>
                  <td>{r.reason}</td>
                  <td>{formatDateTime(r.createdAt, locale)}</td>
                  <td>
                    <ApprovalDecisionForm requestId={r.id} makerId={r.makerId} viewerId={user.id} locale={locale} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/sales/approvals" params={{}} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
