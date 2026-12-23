import { PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '@/app/admin/_lib/gate';
import { DEFAULT_VALIDITY_DAYS } from '@/modules/sales/quotations';
import { QuotationDraftForm } from '../../_components/QuotationDraftForm';
import '../../../css/operations.css';
import '../../../css/quotations.css';

export const dynamic = 'force-dynamic';

export default async function NewQuotation({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const g = await gatePage(PERMISSIONS.QUOTATION_MANAGE, '/admin/sales/quotations/new');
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
      <PageHeader
        title={L('عرض سعر جديد', 'New quotation')}
        subtitle={L('عروض الأسعار › جديد', 'Quotations › New')}
      />
      <QuotationDraftForm
        locale={locale}
        canManage
        customers={customers.map((c) => ({ id: c.id, label: label(c) }))}
        initial={{
          customerId: chosen?.id ?? '',
          customerLabel: chosen ? label(chosen) : '',
          issueDate: today,
          validityDays: DEFAULT_VALIDITY_DAYS,
          notes: null,
          terms: null,
          items: [],
          notesLog: [],
          timeline: [],
        }}
      />
    </div>
  );
}
