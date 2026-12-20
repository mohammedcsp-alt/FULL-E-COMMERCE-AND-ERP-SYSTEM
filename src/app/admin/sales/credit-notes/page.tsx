import Link from 'next/link';
import { PageHeader, Pagination, Money, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listCreditNotes } from '@/modules/sales/credit-notes';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;
const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REJECTED'] as const;

export default async function CreditNotesPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.CREDIT_NOTE_VIEW, '/admin/sales/credit-notes');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as (typeof STATUSES)[number]) : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listCreditNotes({ q, status, page, pageSize: PAGE_SIZE });
  const statusLabel: Record<string, string> = {
    DRAFT: L('مسودة', 'Draft'),
    PENDING_APPROVAL: L('بانتظار الاعتماد', 'Awaiting approval'),
    POSTED: L('مرحّل', 'Posted'),
    REJECTED: L('مرفوض', 'Rejected'),
  };
  return (
    <div className="ops">
      <PageHeader
        title={L('الإشعارات الدائنة', 'Credit Notes')}
        subtitle={L('مستند مستقل مرتبط بفاتورة. لا تُعدَّل الفاتورة الأصلية، ولا يُرحَّل الإشعار قبل اعتماد شخص ثانٍ.', 'Independent document linked to an invoice. The invoice is not changed, and a note posts only after a second person approves.')}
      />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="cn-q">{L('رقم الإشعار أو الفاتورة', 'Credit note or invoice number')}</label>
          <input id="cn-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="cn-status">{L('الحالة', 'Status')}</label>
          <select id="cn-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{statusLabel[s]}</option>
            ))}
          </select>
        </div>
        <div className="adm-filter-actions">
          <button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button>
        </div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد إشعارات دائنة مطابقة.', 'No matching credit notes.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('الفاتورة', 'Invoice')}</th>
                <th>{L('العميل', 'Customer')}</th>
                <th className="num">{L('المبلغ', 'Amount')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('أُنشئ', 'Created')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((n) => (
                <tr key={n.id}>
                  <td className="code">{n.creditNoteNumber}</td>
                  <td className="code">{n.invoiceNumber}</td>
                  <td className="code">{n.customerPhone}</td>
                  <td className="num"><Money value={n.amount} locale={locale} /></td>
                  <td><Badge tone={n.status === 'POSTED' ? 'ok' : n.status === 'REJECTED' ? 'danger' : 'warn'}>{statusLabel[n.status]}</Badge></td>
                  <td>{formatDateTime(n.createdAt, locale)}</td>
                  <td><Link className="btn btn-small" href={`/admin/sales/credit-notes/${n.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/sales/credit-notes" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
