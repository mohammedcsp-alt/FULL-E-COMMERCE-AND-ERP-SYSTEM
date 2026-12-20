import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader, Badge, EmptyState } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getSupplier, SUPPLIER_CURRENCIES } from '@/modules/purchasing/suppliers';
import { getCurrentUser } from '@/lib/session';
import { SupplierForm } from '../../_components/SupplierForm';
import { SkuLinkForm } from '../../_components/SkuLinkForm';
import { formLabels } from '../../_components/labels';
import '../../../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function SupplierDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, `/admin/purchasing/suppliers/${id}`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) notFound();
  const { L, user } = g;
  const supplier = await getSupplier(user, id).catch(() => null);
  if (!supplier) notFound();
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  const labels = formLabels(L);
  return (
    <div className="ops">
      <PageHeader
        title={`${supplier.nameEn} · ${supplier.supplierNumber}`}
        subtitle={supplier.nameAr}
        actions={<Link className="btn" href="/admin/purchasing/suppliers">{L('رجوع إلى الموردين', 'Back to suppliers')}</Link>}
      />
      <p>
        <Badge tone={supplier.status === 'ACTIVE' ? 'ok' : 'neutral'}>{supplier.status === 'ACTIVE' ? L('نشط', 'Active') : L('غير نشط', 'Inactive')}</Badge>
      </p>
      <section aria-labelledby="sup-profile-h">
        <h2 id="sup-profile-h">{L('الملف', 'Profile')}</h2>
        {canManage ? (
          <SupplierForm
            supplierId={supplier.id}
            showStatus
            initial={{
              nameAr: supplier.nameAr,
              nameEn: supplier.nameEn,
              contactName: supplier.contactName ?? '',
              phone: supplier.phone ?? '',
              email: supplier.email ?? '',
              address: supplier.address ?? '',
              country: supplier.country ?? '',
              defaultCurrency: supplier.defaultCurrency,
              paymentTermsDays: supplier.paymentTermsDays,
              status: supplier.status,
            }}
            currencies={SUPPLIER_CURRENCIES}
            labels={labels}
          />
        ) : (
          <dl>
            <dt>{L('جهة الاتصال', 'Contact')}</dt><dd>{supplier.contactName ?? '—'}</dd>
            <dt>{L('الهاتف', 'Phone')}</dt><dd>{supplier.phone ?? '—'}</dd>
            <dt>{L('العملة', 'Currency')}</dt><dd>{supplier.defaultCurrency}</dd>
          </dl>
        )}
      </section>
      <section aria-labelledby="sup-skus-h">
        <h2 id="sup-skus-h">{L('الأصناف المرتبطة', 'Linked SKUs')}</h2>
        {supplier.skuLinks.length === 0 ? (
          <EmptyState>{L('لا توجد أصناف مرتبطة بهذا المورد بعد.', 'No SKUs linked to this supplier yet.')}</EmptyState>
        ) : (
          <div className="table-wrap adm-table">
            <table>
              <thead>
                <tr>
                  <th>{L('رمز الصنف', 'SKU')}</th>
                  <th>{L('الاسم', 'Name')}</th>
                  <th>{L('رمز المورد', 'Supplier code')}</th>
                  <th className="num">{L('مدة التوريد (أيام)', 'Lead time (days)')}</th>
                  <th className="num">{L('آخر سعر وحدة', 'Last unit cost')}</th>
                </tr>
              </thead>
              <tbody>
                {supplier.skuLinks.map((l) => (
                  <tr key={l.id}>
                    <td className="code">{l.sku.sku}</td>
                    <td>{l.sku.nameEn}</td>
                    <td>{l.supplierSkuCode ?? '—'}</td>
                    <td className="num">{l.leadTimeDays}</td>
                    <td className="num">{l.lastUnitCost ? `${l.lastUnitCost.toFixed(4)} ${l.lastCurrency ?? ''}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canManage && supplier.status === 'ACTIVE' ? (
          <SkuLinkForm supplierId={supplier.id} currencies={SUPPLIER_CURRENCIES} labels={labels} />
        ) : null}
      </section>
    </div>
  );
}
