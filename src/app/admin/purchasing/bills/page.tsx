import { randomUUID } from 'node:crypto';
import { PageHeader, Card, EmptyState } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { PERMISSIONS } from '@/lib/rbac';
import { db } from '@/lib/db';
import { SUPPLIER_CURRENCIES } from '@/modules/purchasing/suppliers';
import { supplierBalance } from '@/modules/purchasing/payables';
import { gatePage } from '../../_lib/gate';

export const dynamic = 'force-dynamic';

export default async function SupplierBillsPage() {
  const g = await gatePage(PERMISSIONS.PURCHASE_VIEW, '/admin/purchasing/bills');
  if (!g.ok) return g.node;
  const { L, user, locale } = g;
  const canManage = user.permissions.has(PERMISSIONS.PURCHASE_MANAGE);
  const suppliers = await db.supplier.findMany({ orderBy: { nameEn: 'asc' }, take: 200, select: { id: true, nameEn: true, supplierNumber: true, status: true } });
  const balances = await Promise.all(suppliers.map((s) => supplierBalance(user, s.id).then((b) => ({ s, b }))));
  const opts = suppliers.filter((s) => s.status === 'ACTIVE').map((s) => ({ value: s.id, label: `${s.supplierNumber} · ${s.nameEn}` }));
  const openBills = await db.supplierInvoice.findMany({ orderBy: { issuedOn: 'desc' }, take: 50, select: { id: true, supplierInvoiceNo: true, amountIqd: true, supplier: { select: { nameEn: true } } } });

  return (
    <div className="ops">
      <PageHeader title={L('فواتير الموردين والمدفوعات', 'Supplier bills and payments')} subtitle={L('الدفع يحتاج موافقة مستخدم آخر لديه صلاحية الاعتماد.', 'A payment needs approval by another user with purchase approval rights.')} />

      <table className="adm-table">
        <thead>
          <tr>
            <th>{L('المورد', 'Supplier')}</th>
            <th>{L('إجمالي الفواتير (IQD)', 'Billed (IQD)')}</th>
            <th>{L('المستحق (IQD)', 'Owed (IQD)')}</th>
            <th>{L('إشعارات دائنة (IQD)', 'Credit notes (IQD)')}</th>
            <th>{L('رصيد مقدّم (IQD)', 'Advance (IQD)')}</th>
          </tr>
        </thead>
        <tbody>
          {balances.filter(({ b }) => Number(b.billedIqd) > 0 || Number(b.paidIqd) > 0).map(({ s, b }) => (
            <tr key={s.id}>
              <td>{s.nameEn}</td>
              <td>{b.billedIqd}</td>
              <td>{b.owedIqd}</td>
              <td>{b.creditNotesIqd}</td>
              <td>{b.advanceIqd}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {balances.every(({ b }) => Number(b.billedIqd) === 0 && Number(b.paidIqd) === 0) && <EmptyState>{L('لا توجد فواتير موردين بعد.', 'No supplier bills yet.')}</EmptyState>}

      {canManage && (
        <>
          <Card title={L('تسجيل فاتورة مورد', 'Record a supplier bill')}>
            <ApiForm
              endpoint="/api/v1/admin/purchasing/bills"
              successHref="/admin/purchasing/bills"
              submitLabel={L('تسجيل الفاتورة', 'Record bill')}
              busyLabel={L('جارٍ الحفظ…', 'Saving…')}
              successMessage={L('تم تسجيل الفاتورة.', 'Bill recorded.')}
              fields={[
                { name: 'supplierId', label: L('المورد', 'Supplier'), type: 'select', required: true, options: opts },
                { name: 'purchaseOrderId', label: L('معرّف أمر الشراء (اختياري)', 'Purchase order ID (optional)'), dir: 'ltr' },
                { name: 'supplierInvoiceNo', label: L('رقم فاتورة المورد', 'Supplier invoice number'), required: true, dir: 'ltr' },
                { name: 'currency', label: L('العملة', 'Currency'), type: 'select', required: true, options: SUPPLIER_CURRENCIES.map((c) => ({ value: c, label: c })), defaultValue: 'IQD' },
                { name: 'rateToIqd', label: L('سعر الصرف إلى الدينار', 'Rate to IQD'), required: true, defaultValue: '1', dir: 'ltr' },
                { name: 'amountForeign', label: L('المبلغ', 'Amount'), required: true, dir: 'ltr' },
                { name: 'issuedOn', label: L('تاريخ الإصدار (YYYY-MM-DD)', 'Issued on (YYYY-MM-DD)'), required: true, dir: 'ltr' },
                { name: 'dueOn', label: L('تاريخ الاستحقاق (اختياري)', 'Due on (optional)'), dir: 'ltr' },
              ]}
            />
          </Card>
          <Card title={L('طلب دفعة لمورد (يتطلب اعتماداً)', 'Request a supplier payment (needs approval)')}>
            <ApiForm
              endpoint="/api/v1/admin/purchasing/supplier-payments"
              extra={{ idempotencyKey: randomUUID() }}
              successHref="/admin/purchasing/bills"
              submitLabel={L('إرسال للاعتماد', 'Send for approval')}
              busyLabel={L('جارٍ الإرسال…', 'Sending…')}
              successMessage={L('أُرسل طلب الدفع للاعتماد.', 'Payment request sent for approval.')}
              fields={[
                { name: 'supplierId', label: L('المورد', 'Supplier'), type: 'select', required: true, options: opts },
                { name: 'currency', label: L('العملة', 'Currency'), type: 'select', required: true, options: SUPPLIER_CURRENCIES.map((c) => ({ value: c, label: c })), defaultValue: 'IQD' },
                { name: 'rateToIqd', label: L('سعر الصرف إلى الدينار', 'Rate to IQD'), required: true, defaultValue: '1', dir: 'ltr' },
                { name: 'amountForeign', label: L('المبلغ', 'Amount'), required: true, dir: 'ltr' },
                { name: 'paidOn', label: L('تاريخ الدفع (YYYY-MM-DD)', 'Paid on (YYYY-MM-DD)'), required: true, dir: 'ltr' },
                { name: 'reference', label: L('المرجع', 'Reference') },
                { name: 'reason', label: L('السبب', 'Reason'), required: true },
                { name: 'allocText', label: L('التخصيص: معرّف الفاتورة, المبلغ IQD', 'Allocation: bill ID, amount IQD'), type: 'textarea', dir: 'ltr', help: L('سطر لكل فاتورة. اتركه فارغاً لدفعة مقدّمة.', 'One line per bill. Leave empty for an advance.') },
              ]}
            />
          </Card>
        </>
      )}

      <p className="muted">{L('آخر الفواتير:', 'Recent bills:')} {openBills.map((b) => `${b.supplier.nameEn} ${b.supplierInvoiceNo} (${b.amountIqd.toString()} IQD)`).join(' · ') || '—'}</p>
      <span hidden>{locale}</span>
    </div>
  );
}
