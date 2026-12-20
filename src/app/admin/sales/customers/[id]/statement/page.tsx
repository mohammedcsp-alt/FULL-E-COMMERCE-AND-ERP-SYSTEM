import Link from 'next/link';
import { PageHeader, Money, Badge, Card, EmptyState, ForbiddenNotice } from '@/components/ui';
import { fmtDateTime } from '@/components/ops';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid, NotFoundCard } from '@/app/admin/_lib/gate';
import { canViewStatement, getCustomerStatement, statementRangeFromParams, type StatementRowType } from '@/modules/sales/customer-statement';
import '../../../../css/operations.css';

export const dynamic = 'force-dynamic';

const TYPE_LABEL: Record<StatementRowType, { ar: string; en: string }> = {
  INVOICE: { ar: 'فاتورة', en: 'Invoice' },
  CREDIT_NOTE: { ar: 'إشعار دائن', en: 'Credit note' },
  COD_COLLECTION: { ar: 'COD محصّل', en: 'COD collected' },
  PAYMENT: { ar: 'دفعة', en: 'Payment' },
  PAYMENT_ALLOCATION: { ar: 'تخصيص', en: 'Allocation' },
  PAYMENT_REVERSAL: { ar: 'عكس دفعة', en: 'Payment reversal' },
  RETURN_NOTE: { ar: 'مرتجع (مرجع فقط)', en: 'Return (reference only)' },
};

/**
 * Consolidated customer statement (ISSUE B). Shows every order of one customer in one running ledger. Money is only shown
 * as separate lines (debit, credit, applied) and the closing balance is checked against the authoritative balance.
 */
export default async function CustomerStatementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const path = `/admin/sales/customers/${id}/statement`;
  const g = await gatePage('', path);
  if (!g.ok) return g.node;
  const { L, locale } = g;
  if (!canViewStatement(g.user)) return <ForbiddenNotice locale={locale} />;
  if (!isUuid(id)) return <NotFoundCard message={L('لا يوجد عميل بهذا المعرّف.', 'No customer with this identifier.')} />;

  const qs = new URLSearchParams();
  if (sp.from) qs.set('from', sp.from);
  if (sp.to) qs.set('to', sp.to);
  const query = qs.toString() ? `?${qs.toString()}` : '';

  let st;
  try {
    st = await getCustomerStatement(g.user, id, statementRangeFromParams(new URLSearchParams(qs)));
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <NotFoundCard message={L('لا يوجد عميل بهذا المعرّف.', 'No customer with this identifier.')} />;
    if (e instanceof AppError && e.code === 'VALIDATION_ERROR') {
      return <div className="alert alert-error" role="alert">{e.message}</div>;
    }
    throw e;
  }

  return (
    <div className="ops">
      <PageHeader
        title={`${L('كشف حساب العميل', 'Customer statement')} — ${st.customer.name}`}
        subtitle={L('كل الطلبات في دفتر واحد. الرصيد الموجب = العميل مدين؛ السالب = مستحق للعميل.', 'All orders in one ledger. Positive balance = customer owes; negative = owed to the customer.')}
        actions={
          <>
            <Link className="btn" href={`${path}/print${query}`}>{L('طباعة', 'Print')}</Link>
            <Link className="btn" href={`/api/v1/sales/customers/${id}/statement/export${query}`}>{L('تصدير CSV', 'Export CSV')}</Link>
            <Link className="btn" href={`/api/v1/sales/customers/${id}/statement${query}`}>JSON</Link>
          </>
        }
      />

      <Card title={L('الفترة', 'Period')}>
        <form method="get" className="ops-form">
          <label htmlFor="from">{L('من', 'From')}</label>
          <input id="from" name="from" type="date" defaultValue={sp.from ?? ''} />
          <label htmlFor="to">{L('إلى', 'To')}</label>
          <input id="to" name="to" type="date" defaultValue={sp.to ?? ''} />
          <button type="submit" className="btn btn-primary">{L('عرض', 'Show')}</button>
          <Link className="btn" href={path}>{L('كل المدة', 'All time')}</Link>
        </form>
        <p className="field-help">{L('التاريخ حسب توقيت بغداد، شاملاً اليوم. الرصيد الافتتاحي = كل ما قبل بداية الفترة.', 'Baghdad calendar days, inclusive. Opening balance = everything before the start of the period.')}</p>
      </Card>

      <div className="ops-grid">
        <Card title={L('الملخص', 'Summary')}>
          <dl className="ops-dl">
            <dt>{L('الرصيد الافتتاحي', 'Opening balance')}</dt>
            <dd><Money value={st.openingBalance} locale={locale} /></dd>
            <dt>{L('مدين في الفترة', 'Debits in period')}</dt>
            <dd><Money value={st.periodTotals.debit} locale={locale} /></dd>
            <dt>{L('دائن في الفترة', 'Credits in period')}</dt>
            <dd><Money value={st.periodTotals.credit} locale={locale} /></dd>
            <dt>{L('الرصيد الختامي', 'Closing balance')}</dt>
            <dd><strong><Money value={st.closingBalance} locale={locale} /></strong> IQD</dd>
          </dl>
        </Card>
        <Card title={L('المطابقة', 'Reconciliation')}>
          <dl className="ops-dl">
            <dt>{L('الرصيد المحسوب من السجلات', 'Authoritative balance (from source records)')}</dt>
            <dd><Money value={st.authoritativeBalance} locale={locale} /></dd>
            <dt>{L('نتيجة المطابقة', 'Check')}</dt>
            <dd>
              {st.reconciles ? <Badge tone="ok">{L('متطابق', 'Reconciled')}</Badge> : <Badge tone="danger">{L('غير متطابق', 'Not reconciled')} ({st.difference})</Badge>}
            </dd>
          </dl>
          <p className="field-help">{L('المعادلة: فواتير الطلبات الحالية − الإشعارات الدائنة المرحّلة − COD المحصّل من الشركة − الدفعات النشطة (المعكوسة معتمدة لا تُحسب).', 'Formula: current invoices − posted credit notes − COD collected by couriers − active payments (approved reversals are excluded).')}</p>
        </Card>
      </div>

      {st.warnings.length > 0 && (
        <Card title={L('تنبيهات', 'Warnings')}>
          <ul>
            {st.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={L('الحركات', 'Transactions')}>
        {st.rows.length === 0 ? (
          <EmptyState>{L('لا توجد حركات في هذه الفترة.', 'No transactions in this period.')}</EmptyState>
        ) : (
          <div className="table-wrap adm-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">{L('التاريخ', 'Date')}</th>
                  <th scope="col">{L('النوع', 'Type')}</th>
                  <th scope="col">{L('المرجع', 'Reference')}</th>
                  <th scope="col">{L('الطلب', 'Order')}</th>
                  <th scope="col">{L('الوصف', 'Description')}</th>
                  <th scope="col" className="num">{L('مدين', 'Debit')}</th>
                  <th scope="col" className="num">{L('دائن', 'Credit')}</th>
                  <th scope="col" className="num">{L('مُخصّص للفاتورة', 'Applied')}</th>
                  <th scope="col" className="num">{L('الرصيد', 'Balance')}</th>
                </tr>
              </thead>
              <tbody>
                {st.rows.map((r, idx) => (
                  <tr key={`${r.reference}-${r.type}-${idx}`} className={r.parent ? 'muted' : undefined}>
                    <td>{fmtDateTime(r.date, locale)}</td>
                    <td>{L(TYPE_LABEL[r.type].ar, TYPE_LABEL[r.type].en)}</td>
                    <td className="code">
                      {r.href ? <Link href={r.href}>{r.reference}</Link> : r.reference}
                      {r.invoiceNumber && r.type !== 'INVOICE' && r.type !== 'PAYMENT_ALLOCATION' && <div className="muted">{r.invoiceNumber}</div>}
                    </td>
                    <td className="code">{r.orderNumber ?? '—'}</td>
                    <td>{r.description}</td>
                    <td className="num">{r.debit !== null && r.debit !== '0' ? <Money value={r.debit} locale={locale} /> : ''}</td>
                    <td className="num">{r.credit !== null && r.credit !== '0' ? <Money value={r.credit} locale={locale} /> : ''}</td>
                    <td className="num">{r.applied !== null ? <Money value={r.applied} locale={locale} /> : ''}</td>
                    <td className="num">{r.balance !== null ? <Money value={r.balance} locale={locale} /> : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="field-help">
        {L('الإرجاع يظهر كمرجع فقط؛ المال يتحرك عبر إشعار دائن. الدفعات المعكوسة المعتمدة تظهر كخصم عند تاريخ العكس.', 'Returns appear as references only; money moves through a credit note. Approved payment reversals appear as a debit on the reversal date.')}
      </p>
    </div>
  );
}
