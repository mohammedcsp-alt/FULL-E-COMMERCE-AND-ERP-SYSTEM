import { PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '@/app/admin/_lib/gate';
import { SALES_CHANNELS } from '@/modules/sales/sales-orders';
import { SalesOrdersGrid } from '../_components/SalesOrdersGrid';
import '../../css/operations.css';
import '../../css/quotations.css';

export const dynamic = 'force-dynamic';

export default async function SalesOrdersPage() {
  const g = await gatePage(PERMISSIONS.ORDER_VIEW, '/admin/sales/orders');
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  const customers = await db.user.findMany({
    where: { userType: 'CUSTOMER', status: 'ACTIVE' },
    orderBy: { phone: 'asc' },
    take: 300,
    select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } },
  });
  return (
    <div className="ops ops-quotations">
      <PageHeader title={L('المبيعات', 'Sales')} subtitle={L('أوامر البيع', 'Sales orders')} />
      <SalesOrdersGrid
        locale={locale}
        canManage={user.permissions.has(PERMISSIONS.ORDER_EDIT_ADMIN)}
        customers={customers.map((c) => ({ id: c.id, label: `${c.phone} · ${c.customerProfile?.legalName ?? c.customerProfile?.displayName ?? ''}`.trim() }))}
        channels={SALES_CHANNELS.map((c) => ({ ...c }))}
      />
    </div>
  );
}
