import { PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { gatePage } from '../_lib/gate';
import '../css/operations.css';
import '../css/customers.css';
import { CustomersGrid } from './_components/CustomersGrid';
import { customerLabels } from './_components/labels';

export const dynamic = 'force-dynamic';

/** CUST-GRID: customers tab. The grid loads data from /api/v1/admin/customers; this page provides permissions and form options. */
export default async function AdminCustomers() {
  const g = await gatePage(PERMISSIONS.CUSTOMER_VIEW, '/admin/customers');
  if (!g.ok) return g.node;
  const { L, locale, user } = g;

  const [categories, governorates, priceLevels] = await Promise.all([
    db.customerCategory.findMany({ where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } }),
    db.governorate.findMany({ where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }], select: { id: true, nameAr: true, nameEn: true } }),
    db.priceLevel.findMany({ where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }], select: { id: true, code: true, name: true } }),
  ]);

  const labels = customerLabels(L);
  return (
    <div className="ops ops-customers">
      <PageHeader title={labels.title} subtitle={labels.subtitle} />
      <CustomersGrid
        locale={locale}
        labels={labels}
        categories={categories.map((c) => ({ id: c.id, name: c.name }))}
        governorates={governorates.map((c) => ({ id: c.id, name: locale === 'ar' ? c.nameAr : c.nameEn }))}
        priceLevels={priceLevels.map((p) => ({ id: p.id, name: `${p.code} — ${p.name}` }))}
        perms={{
          create: user.permissions.has(PERMISSIONS.CUSTOMER_CREATE),
          edit: user.permissions.has(PERMISSIONS.CUSTOMER_EDIT_COMMERCIAL),
          archive: user.permissions.has(PERMISSIONS.CUSTOMER_DELETE),
          approve: user.permissions.has(PERMISSIONS.CUSTOMER_APPROVE),
        }}
      />
    </div>
  );
}
