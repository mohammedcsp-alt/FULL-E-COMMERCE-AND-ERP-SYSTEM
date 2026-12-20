import { PageHeader, Card } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '@/app/admin/_lib/gate';
import { DEFAULT_VALIDITY_DAYS } from '@/modules/sales/quotations';
import { QuotationEditor } from '../../_components/QuotationEditor';
import '../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function NewQuotation({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const g = await gatePage(PERMISSIONS.QUOTATION_MANAGE, '/admin/sales/quotations/new');
  if (!g.ok) return g.node;
  const { L, locale } = g;
  const sp = await searchParams;
  const customers = await db.user.findMany({
    where: { userType: 'CUSTOMER', status: 'ACTIVE' },
    orderBy: { phone: 'asc' },
    take: 200,
    select: { id: true, phone: true, customerProfile: { select: { displayName: true } } },
  });
  const chosen = customers.find((c) => c.id === sp.customer);
  return (
    <div className="ops">
      <PageHeader title={L('عرض سعر جديد', 'New quotation')} subtitle={L('اختر العميل ثم أضف المنتجات. الأسعار حسب فئة العميل الحالية.', 'Choose the customer, then add products. Prices follow the customer’s current tier.')} />
      <Card title={L('العميل', 'Customer')}>
        <form method="GET" className="adm-filters">
          <div className="field">
            <label htmlFor="qt-customer">{L('العميل', 'Customer')}</label>
            <select id="qt-customer" name="customer" defaultValue={chosen?.id ?? ''}>
              <option value="">{L('اختر…', 'Choose…')}</option>
              {customers.map((c) => (<option key={c.id} value={c.id}>{c.phone} · {c.customerProfile?.displayName ?? ''}</option>))}
            </select>
          </div>
          <div className="adm-filter-actions"><button type="submit" className="btn">{L('متابعة', 'Continue')}</button></div>
        </form>
      </Card>
      {chosen && (
        <Card title={L('المنتجات', 'Products')}>
          <QuotationEditor locale={locale} initial={{ customerId: chosen.id, validityDays: DEFAULT_VALIDITY_DAYS, notes: null, terms: null, items: [] }} />
        </Card>
      )}
    </div>
  );
}
