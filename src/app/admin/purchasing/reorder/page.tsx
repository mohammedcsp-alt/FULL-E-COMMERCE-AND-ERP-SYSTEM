import { PageHeader, Card, EmptyState } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { listReorderSuggestions } from '@/modules/purchasing/reorder';
import { gatePage } from '../../_lib/gate';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function ReorderPage() {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/reorder');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const rows = await listReorderSuggestions(user);
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  return (
    <div className="ops">
      <PageHeader title={L('اقتراحات إعادة الطلب', 'Reorder suggestions')} subtitle={L('اقتراحات فقط. لا يُنشأ أي أمر تلقائياً. الصافي = المتاح + المطلوب من الموردين − الطلبات المعلّقة.', 'Suggestions only. Nothing is ordered automatically. Net = available + on order − unmet backorders.')} />
      {rows.length === 0 ? (
        <EmptyState>{L('لا توجد أصناف تحت حد إعادة الطلب.', 'No SKUs at or below their reorder level.')}</EmptyState>
      ) : (
        <table className="adm-table">
          <thead>
            <tr>
              <th>SKU</th><th>{L('المتاح', 'Available')}</th><th>{L('مطلوب من الموردين', 'On order')}</th><th>{L('طلبات متأخرة', 'Unmet backorders')}</th>
              <th>{L('الصافي', 'Net')}</th><th>{L('الحد', 'Level')}</th><th>{L('الكمية المقترحة', 'Suggested')}</th><th>{L('المورد المقترح', 'Suggested supplier')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.skuId}>
                <td className="code">{r.sku}</td>
                <td>{r.available}</td>
                <td>{r.onOrder}</td>
                <td>{r.unmetBackorders}</td>
                <td>{r.netPosition}</td>
                <td>{r.reorderLevel}</td>
                <td>{r.suggestedQty}</td>
                <td>{r.supplier ? `${r.supplier.nameEn}${r.supplier.lastUnitCost ? ` (${r.supplier.lastUnitCost})` : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && rows.length > 0 && (
        <Card title={L('إنشاء طلب شراء مسودة من الاقتراحات', 'Create a draft purchase request from suggestions')}>
          <ApiForm endpoint="/api/v1/admin/purchasing/reorder/requests" successHref="/admin/purchasing/requests" submitLabel={L('إنشاء المسودة', 'Create draft')} busyLabel={L('جارٍ الإنشاء…', 'Creating…')} successMessage={L('أُنشئ طلب الشراء كمسودة.', 'Draft request created.')} fields={[]} />
        </Card>
      )}
      {canManage && (
        <Card title={L('تحديد حد إعادة الطلب لصنف', 'Set reorder level for a SKU')}>
          <ApiForm
            endpoint="/api/v1/admin/purchasing/reorder/settings"
            submitLabel={L('حفظ', 'Save')}
            busyLabel={L('جارٍ الحفظ…', 'Saving…')}
            successMessage={L('تم الحفظ.', 'Saved.')}
            fields={[
              { name: 'skuCode', label: L('رمز الصنف', 'SKU code'), required: true, dir: 'ltr' },
              { name: 'reorderLevel', label: L('حد إعادة الطلب', 'Reorder level'), type: 'number', required: true, step: 1, dir: 'ltr' },
              { name: 'reorderQty', label: L('كمية إعادة الطلب', 'Reorder quantity'), type: 'number', required: true, step: 1, dir: 'ltr' },
            ]}
          />
        </Card>
      )}
    </div>
  );
}
