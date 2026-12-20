import Link from 'next/link';
import { PageHeader, Pagination, Badge, EmptyState } from '@/components/ui';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { listSuppliers, SUPPLIER_STATUSES } from '@/modules/purchasing/suppliers';
import '../../css/operations.css';

export const dynamic = 'force-dynamic';

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/suppliers');
  if (!g.ok) return g.node;
  const { L, user } = g;
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 80);
  const status = (SUPPLIER_STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as (typeof SUPPLIER_STATUSES)[number]) : '';
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const { items, total } = await listSuppliers(user, { q, status, page, pageSize: 25 });
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  return (
    <div className="ops">
      <PageHeader
        title={L('الموردون', 'Suppliers')}
        subtitle={L('ملفات الموردين وعلاقاتهم بالأصناف ومدد التوريد وآخر تكلفة معروفة.', 'Supplier profiles, their SKU relationships, lead times and last known costs.')}
        actions={canManage ? <Link className="btn btn-primary" href="/admin/purchasing/suppliers/new">{L('مورد جديد', 'New supplier')}</Link> : null}
      />
      <form method="GET" className="adm-filters" role="search">
        <div className="field">
          <label htmlFor="sup-q">{L('رقم المورد أو الاسم', 'Supplier number or name')}</label>
          <input id="sup-q" name="q" type="search" defaultValue={q} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="sup-status">{L('الحالة', 'Status')}</label>
          <select id="sup-status" name="status" defaultValue={status}>
            <option value="">{L('الكل', 'All')}</option>
            <option value="ACTIVE">{L('نشط', 'Active')}</option>
            <option value="INACTIVE">{L('غير نشط', 'Inactive')}</option>
          </select>
        </div>
        <div className="adm-filter-actions"><button type="submit" className="btn btn-primary">{L('تصفية', 'Filter')}</button></div>
      </form>
      {items.length === 0 ? (
        <EmptyState>{L('لا يوجد موردون مطابقون.', 'No matching suppliers.')}</EmptyState>
      ) : (
        <div className="table-wrap adm-table">
          <table>
            <thead>
              <tr>
                <th>{L('الرقم', 'No.')}</th>
                <th>{L('الاسم', 'Name')}</th>
                <th>{L('جهة الاتصال', 'Contact')}</th>
                <th>{L('العملة', 'Currency')}</th>
                <th className="num">{L('مدة السداد (يوم)', 'Terms (days)')}</th>
                <th className="num">{L('الأصناف المرتبطة', 'Linked SKUs')}</th>
                <th>{L('الحالة', 'Status')}</th>
                <th><span className="sr-only">{L('فتح', 'Open')}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <td className="code">{s.supplierNumber}</td>
                  <td>{s.nameEn} <small>{s.nameAr}</small></td>
                  <td>{s.contactName ?? '—'}{s.phone ? <small> · {s.phone}</small> : null}</td>
                  <td>{s.defaultCurrency}</td>
                  <td className="num">{s.paymentTermsDays}</td>
                  <td className="num">{s.skuCount}</td>
                  <td><Badge tone={s.status === 'ACTIVE' ? 'ok' : 'neutral'}>{s.status === 'ACTIVE' ? L('نشط', 'Active') : L('غير نشط', 'Inactive')}</Badge></td>
                  <td><Link className="btn btn-small" href={`/admin/purchasing/suppliers/${s.id}`}>{L('فتح', 'Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={25} total={total} basePath="/admin/purchasing/suppliers" params={{ q, status }} labels={{ prev: L('السابق', 'Previous'), next: L('التالي', 'Next'), of: 'of' }} />
    </div>
  );
}
