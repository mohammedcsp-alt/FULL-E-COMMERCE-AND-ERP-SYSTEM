import { PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '@/app/admin/_lib/gate';
import { SALES_CHANNELS } from '@/modules/sales/sales-orders';
import { SalesOrderDraftForm } from '../../_components/SalesOrderDraftForm';
import '../../../css/operations.css';
import '../../../css/quotations.css';

export const dynamic = 'force-dynamic';

export default async function NewSalesOrder({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const g = await gatePage(PERMISSIONS.ORDER_EDIT_ADMIN, '/admin/sales/orders/new');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const customers = await db.user.findMany({
    where: { userType: 'CUSTOMER', status: 'ACTIVE' },
    orderBy: { phone: 'asc' },
    take: 300,
    select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } },
  });
  const label = (c: (typeof customers)[number]) => `${c.phone} · ${c.customerProfile?.legalName ?? c.customerProfile?.displayName ?? ''}`.trim();
  const chosen = customers.find((c) => c.id === sp.customer);
  const today = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
  return (
    <div className="ops ops-quotations">
      <PageHeader title={L('أمر بيع جديد', 'New sales order')} subtitle={L('أوامر البيع › جديد', 'Sales orders › New')} />
      <SalesOrderDraftForm
        locale={locale}
        customers={customers.map((c) => ({ id: c.id, label: label(c) }))}
        channels={SALES_CHANNELS.map((c) => ({ ...c }))}
        initial={{ id: null, customerId: chosen?.id ?? '', salesChannel: '', issueDate: today, deliveryDate: null, shippingRequested: false, generalNote: null, orderDiscount: null, lines: [] }}
      />
    </div>
  );
}
