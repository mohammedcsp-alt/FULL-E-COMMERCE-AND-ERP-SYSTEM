import Link from 'next/link';
import { PageHeader } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { SUPPLIER_CURRENCIES } from '@/modules/purchasing/suppliers';
import { SupplierForm } from '../../_components/SupplierForm';
import { formLabels } from '../../_components/labels';
import '../../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function NewSupplierPage() {
  const g = await gatePage(PERMISSIONS.PURCHASE_MANAGE, '/admin/purchasing/suppliers/new');
  if (!g.ok) return g.node;
  const { L } = g;
  return (
    <div className="ops">
      <PageHeader
        title={L('مورد جديد', 'New supplier')}
        subtitle={L('تُنشأ أرقام الموردين تلقائياً. تُربط الأصناف بالمورد من صفحة المورد بعد الحفظ.', 'Supplier numbers are assigned automatically. Link SKUs from the supplier page after saving.')}
        actions={<Link className="btn" href="/admin/purchasing/suppliers">{L('رجوع', 'Back')}</Link>}
      />
      <SupplierForm
        initial={{ nameAr: '', nameEn: '', contactName: '', phone: '', email: '', address: '', country: '', defaultCurrency: 'IQD', paymentTermsDays: 0 }}
        currencies={SUPPLIER_CURRENCIES}
        labels={formLabels(L)}
      />
    </div>
  );
}
