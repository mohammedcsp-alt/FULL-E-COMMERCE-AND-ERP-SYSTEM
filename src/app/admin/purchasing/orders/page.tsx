import Link from 'next/link';
import { PageHeader, Badge, EmptyState, Pagination, Card } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { SUPPLIER_CURRENCIES } from '@/modules/purchasing/suppliers';
import { listPurchaseOrders } from '@/modules/purchasing/orders';
import { gatePage } from '../../_lib/gate';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;

export default async function PurchaseOrdersPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/orders');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { rows, total } = await listPurchaseOrders(user, { page, pageSize: PAGE_SIZE });
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  const suppliers = canManage ? await db.supplier.findMany({ where: { status: 'ACTIVE' }, orderBy: { nameEn: 'asc' }, select: { id: true, nameEn: true, supplierNumber: true } }) : [];

  return (
    <div className="ops">
      <PageHeader title={L('أوامر الشراء', 'Purchase orders')} subtitle={L('أمر الشراء يُعتمد من مستخدم آخر قبل استلام البضاعة.', 'A purchase order is approved by another user before goods are received.')} />
      {canManage && (
        <Card title={L('أمر شراء جديد', 'New purchase order')}>
          <ApiForm
            endpoint="/api/v1/admin/purchasing/orders"
            successHref="/admin/purchasing/orders"
            submitLabel={L('إنشاء المسودة', 'Create draft')}
            busyLabel={L('جارٍ الإنشاء…', 'Creating…')}
            successMessage={L('تم إنشاء المسودة.', 'Draft created.')}
            fields={[
              { name: 'supplierId', label: L('المورد', 'Supplier'), type: 'select', required: true, options: suppliers.map((s) => ({ value: s.id, label: `${s.supplierNumber} · ${s.nameEn}` })) },
              { name: 'currency', label: L('العملة', 'Currency'), type: 'select', required: true, options: SUPPLIER_CURRENCIES.map((c) => ({ value: c, label: c })), defaultValue: 'IQD' },
              { name: 'fxRateToIqd', label: L('سعر الصرف إلى الدينار', 'Rate to IQD'), required: true, defaultValue: '1', dir: 'ltr', help: L('يُحفظ مع الأمر ولا يتغير لاحقاً. الدينار = 1.', 'Stored with the order and never changed later. IQD = 1.') },
              { name: 'orderDate', label: L('تاريخ الأمر (YYYY-MM-DD)', 'Order date (YYYY-MM-DD)'), required: true, dir: 'ltr' },
              { name: 'expectedDate', label: L('التاريخ المتوقع (اختياري)', 'Expected date (optional)'), dir: 'ltr' },
              { name: 'linesText', label: L('البنود: رمز SKU, الكمية, سعر الوحدة', 'Lines: SKU, quantity, unit cost'), type: 'textarea', required: true, dir: 'ltr', help: L('سطر لكل صنف.', 'One line per SKU.') },
              { name: 'note', label: L('ملاحظة', 'Note') },
            ]}
          />
        </Card>
      )}
      {rows.length === 0 ? (
        <EmptyState>{L('لا توجد أوامر شراء.', 'No purchase orders.')}</EmptyState>
      ) : (
        <table className="adm-table">
          <thead>
            <tr>
              <th>{L('الرقم', 'Number')}</th>
              <th>{L('المورد', 'Supplier')}</th>
              <th>{L('الحالة', 'Status')}</th>
              <th>{L('البنود', 'Lines')}</th>
              <th>{L('العملة', 'Currency')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/admin/purchasing/orders/${r.id}`} className="code">{r.poNumber}</Link></td>
                <td>{r.supplier.nameEn}</td>
                <td><Badge tone={r.status === 'RECEIVED' || r.status === 'APPROVED' ? 'ok' : r.status === 'CANCELLED' ? 'danger' : 'neutral'}>{r.status}</Badge></td>
                <td>{r._count.lines}</td>
                <td>{r.currency}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} basePath="/admin/purchasing/orders" params={{}} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
