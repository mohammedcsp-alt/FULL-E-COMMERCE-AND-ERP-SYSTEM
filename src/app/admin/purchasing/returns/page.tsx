import { PageHeader, EmptyState, Pagination } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '../../_lib/gate';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';
const PAGE_SIZE = 25;

export default async function PurchaseReturnsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/returns');
  if (!g.ok) return g.node;
  const { L } = g;
  const page = Math.max(1, Number((await searchParams).page ?? 1) || 1);
  const [rows, total] = await Promise.all([
    db.purchaseReturn.findMany({ orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { supplier: { select: { nameEn: true } }, creditNote: { select: { creditNo: true, amountIqd: true } }, purchaseOrder: { select: { poNumber: true } } } }),
    db.purchaseReturn.count(),
  ]);
  return (
    <div className="ops">
      <PageHeader title={L('مرتجعات الشراء', 'Purchase returns')} subtitle={L('تُرسل من صفحة أمر الشراء. لا يتغير المخزون ولا الرصيد إلا بعد موافقة مستخدم آخر.', 'Requested from the purchase order page. Stock and balances change only after another user approves.')} />
      {rows.length === 0 ? (
        <EmptyState>{L('لا توجد مرتجعات بعد.', 'No returns yet.')}</EmptyState>
      ) : (
        <table className="adm-table">
          <thead><tr><th>{L('الرقم', 'Code')}</th><th>{L('أمر الشراء', 'PO')}</th><th>{L('المورد', 'Supplier')}</th><th>{L('الحالة', 'Status')}</th><th>{L('الكمية', 'Qty')}</th><th>{L('قيمة الإشعار (IQD)', 'Credit (IQD)')}</th><th>{L('إشعار دائن', 'Credit note')}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="code">{r.code}</td>
                <td>{r.purchaseOrder.poNumber}</td>
                <td>{r.supplier.nameEn}</td>
                <td>{r.status}</td>
                <td>{r.totalQty}</td>
                <td>{r.creditAmountIqd.toString()}</td>
                <td>{r.creditNote?.creditNo ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/purchasing/returns" params={{}} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
