import Link from 'next/link';
import { PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '@/app/admin/_lib/gate';
import { QuotationsGrid } from '../_components/QuotationsGrid';
import '../../css/operations.css';
import '../../css/quotations.css';

export const dynamic = 'force-dynamic';

export default async function QuotationsPage() {
  const g = await gatePage(PERMISSIONS.QUOTATION_VIEW, '/admin/sales/quotations');
  if (!g.ok) return g.node;
  const { L, locale, user } = g;
  const canManage = user.permissions.has(PERMISSIONS.QUOTATION_MANAGE);
  const customers = await db.user.findMany({
    where: { userType: 'CUSTOMER' },
    orderBy: { phone: 'asc' },
    take: 300,
    select: { id: true, phone: true, customerProfile: { select: { displayName: true, legalName: true } } },
  });
  return (
    <div className="ops ops-quotations">
      <PageHeader
        title={L('عروض الأسعار', 'Quotations')}
        subtitle={L('أسعار مثبتة حسب فئة العميل. لا تحجز العرض مخزوناً ولا ينشئ قيوداً مالية. يُحوَّل إلى أمر بيع بعد القبول.', 'Prices fixed to the customer’s tier. A quotation reserves no stock and posts no money. It converts to a sales order after acceptance.')}
        actions={canManage ? <Link className="btn btn-primary qt-add" href="/admin/sales/quotations/new" aria-label={L('إضافة عرض سعر', 'Add quotation')}>+</Link> : undefined}
      />
      <QuotationsGrid
        locale={locale}
        canManage={canManage}
        customers={customers.map((c) => ({ id: c.id, label: `${c.phone} · ${c.customerProfile?.legalName ?? c.customerProfile?.displayName ?? ''}`.trim() }))}
      />
    </div>
  );
}
