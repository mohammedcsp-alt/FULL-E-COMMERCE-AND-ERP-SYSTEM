import Link from 'next/link';
import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { formatDateTime } from '@/lib/time';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listPayments } from '@/modules/sales/payments';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.PAYMENT_VIEW, '/admin/sales/payments');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = sp.status === 'RECORDED' || sp.status === 'REVERSAL_PENDING' || sp.status === 'REVERSED' ? sp.status : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listPayments({ q, status, page, pageSize: 25 });
  const label: Record<string, string> = { RECORDED: L('مسجّلة', 'Recorded'), REVERSAL_PENDING: L('بانتظار اعتماد العكس', 'Reversal pending'), REVERSED: L('معكوسة', 'Reversed') };
  return (
    <div className="ops">
      <PageHeader title={L('مدفوعات العملاء', 'Customer Payments')} subtitle={L('نقد أو حوالة بنكية مستلمة مباشرة. تحصيل شركات التوصيل (COD) يُسجَّل من تقارير الشركات في المحاسبة.', 'Cash or bank transfers received directly. Courier COD collections are recorded from courier reports in accounting.')} />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="pay-q">{L('رقم الدفعة أو الطلب', 'Payment or order number')}</label>
          <input id="pay-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="pay-status">{L('الحالة', 'Status')}</label>
          <select id="pay-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            <option value="RECORDED">{label.RECORDED}</option>
            <option value="REVERSAL_PENDING">{label.REVERSAL_PENDING}</option>
            <option value="REVERSED">{label.REVERSED}</option>
          </select>
        </div>
        <div className="adm-filter-actions"><button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button></div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا توجد دفعات مطابقة.', 'No matching payments.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('الطلب', 'Order')}</th>
                <th>{L('الطريقة', 'Method')}</th>
                <th className="num">{L('المبلغ', 'Amount')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th>{L('التاريخ', 'Received')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td className="code">{p.paymentNumber}</td>
                  <td className="code">{p.orderNumber}</td>
                  <td>{p.method === 'CASH' ? L('نقداً', 'Cash') : L('حوالة', 'Bank transfer')}</td>
                  <td className="num">{p.amount}</td>
                  <td><Badge tone={p.status === 'RECORDED' ? 'ok' : p.status === 'REVERSED' ? 'neutral' : 'warn'}>{label[p.status]}</Badge></td>
                  <td>{formatDateTime(p.receivedAt, locale)}</td>
                  <td><Link className="btn btn-small" href={`/admin/sales/payments/${p.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={25} total={total} basePath="/admin/sales/payments" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
