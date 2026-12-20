import { Badge, Card, EmptyState, ForbiddenNotice, LoginRequired, Money, PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/components/ops';
import { currentLocale, localized } from '@/lib/i18n';
import { getCurrentUser } from '@/lib/session';
import { userWithPermission } from '@/lib/page-guards';
import { PERMISSIONS } from '@/lib/rbac';
import { getShippingBalances, type CourierBalanceRow, type TotalsRow, type SettlementEvent } from '@/modules/accounting/shipping-balances';
import { rangeDate } from '@/modules/accounting/views';
import { AccountingNav } from '../AccountingNav';

export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<SettlementEvent['kind'], { ar: string; en: string }> = {
  COD_CONFIRMED: { ar: 'تأكيد تحصيل COD', en: 'COD collection confirmed' },
  TRANSFER_RECEIVED: { ar: 'تحويل مستلم', en: 'Transfer received' },
  TRANSFER_ALLOCATED: { ar: 'تخصيص تحويل', en: 'Transfer allocated' },
  FEE_PAID: { ar: 'دفعة أجور', en: 'Fee paid' },
  ADJUSTMENT: { ar: 'تعديل مالي', en: 'Adjustment' },
};

/**
 * Shipping balances (V3.4 SAL-11). Per courier: COD expected, collected, awaiting confirmation, due, transfers, outstanding,
 * fees and rejected/returned charges, plus settlement history and reconciliation checks. Balances are all-time; the date
 * range filters only the history. Read-only: money actions live on the shipment, remittance and courier pages.
 */
export default async function ShippingBalancesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const locale = await currentLocale();
  const L = (ar: string, en: string) => localized(locale, ar, en);
  const sp = await searchParams;
  const path = '/accounting/shipping-balances';

  if (!(await getCurrentUser())) return <LoginRequired locale={locale} next={path} />;
  const user = await userWithPermission(PERMISSIONS.FINANCE_VIEW);
  if (!user) return <ForbiddenNotice locale={locale} />;

  const from = rangeDate(sp.from, 'start');
  const to = rangeDate(sp.to, 'end');
  const data = await getShippingBalances(user, { from, to });
  const t: TotalsRow = data.totals;

  const cashCols: Array<{ key: keyof CourierBalanceRow; ar: string; en: string }> = [
    { key: 'codExpected', ar: 'COD المتوقع', en: 'Expected COD' },
    { key: 'codCollected', ar: 'COD المحصّل (مؤكد)', en: 'Collected COD (confirmed)' },
    { key: 'codAwaitingConfirmation', ar: 'COD بانتظار التأكيد', en: 'COD awaiting confirmation' },
    { key: 'codNotCollectable', ar: 'مرفوض / مرتجع (لا تحصيل)', en: 'Rejected / returned (no COD)' },
    { key: 'courierDue', ar: 'المستحق من الشركة', en: 'Courier due' },
    { key: 'transferGross', ar: 'التحويلات المستلمة', en: 'Transfers received' },
    { key: 'transfersAllocatedToShipments', ar: 'المخصّص للشحنات', en: 'Allocated to shipments' },
    { key: 'unallocatedTransfers', ar: 'تحويلات غير مخصصة', en: 'Unallocated transfers' },
    { key: 'merchantOutstanding', ar: 'الرصيد المتبقي على الشركة', en: 'Outstanding courier balance' },
  ];
  const feeCols: Array<{ key: keyof CourierBalanceRow; ar: string; en: string }> = [
    { key: 'customerDeliveryFees', ar: 'رسوم توصيل العميل (منفصلة)', en: 'Customer delivery fees (separate)' },
    { key: 'courierFeesDeductedFromCod', ar: 'أجور مخصومة من COD (صافي)', en: 'Fees deducted from COD (NET)' },
    { key: 'courierFeesPayableSeparately', ar: 'أجور تُدفع منفصلاً (إجمالي)', en: 'Fees payable separately (GROSS)' },
    { key: 'rejectedReturnedFeesPayable', ar: 'أجور مرفوض/مرتجع (إجمالي)', en: 'Rejected/returned fees (GROSS)' },
    { key: 'courierFeePayments', ar: 'دفعات الأجور', en: 'Fee payments' },
    { key: 'courierFeesOutstanding', ar: 'أجور متبقية', en: 'Fees outstanding' },
    { key: 'netPosition', ar: 'المركز الصافي (مجموع التزامين)', en: 'Net position (sum of two obligations)' },
  ];

  const render = (row: object, key: keyof CourierBalanceRow) => {
    const v = (row as Record<string, unknown>)[key] as string | null | number;
    if (typeof v === 'number') return v;
    if (v === null || v === undefined) return <span className="muted">{L('لم يُؤكَّد بعد', 'Not confirmed yet')}</span>;
    return <Money value={v} locale={locale} />;
  };

  return (
    <section className="stack">
      <PageHeader
        title={L('أرصدة الشحن', 'Shipping balances')}
        subtitle={L('أرصدة كل شركة توصيل: COD والتحويلات والأجور. القيم منفصلة دائماً، ولا تُدمج التزامات مختلفة.', 'Each courier balance: COD, transfers and fees. Values are always separate; different obligations are never merged.')}
      />
      <AccountingNav locale={locale} current={path} />

      <Card title={L('سجل التسوية', 'Settlement history')}>
        <form method="get" className="ops-form">
          <label htmlFor="from">{L('من', 'From')}</label>
          <input id="from" name="from" type="date" defaultValue={sp.from ?? ''} />
          <label htmlFor="to">{L('إلى', 'To')}</label>
          <input id="to" name="to" type="date" defaultValue={sp.to ?? ''} />
          <button type="submit" className="btn btn-primary">{L('عرض', 'Show')}</button>
        </form>
        <p className="field-help">{L('الأرصدة أعلاه تراكمية حتى الآن. التاريخ يحدد السجل فقط.', 'Balances above are cumulative to now. The date range only filters the history.')}</p>
      </Card>

      <Card title={L('الرصيد النقدي لكل شركة', 'Cash position by courier')}>
        {data.courierRows.length === 0 ? (
          <EmptyState>{L('لا توجد شركات توصيل بعد.', 'No couriers yet.')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{L('الشركة', 'Courier')}</th>
                  <th scope="col" className="num">{L('الشحنات', 'Shipments')}</th>
                  <th scope="col" className="num">{L('مرفوض', 'Rejected')}</th>
                  <th scope="col" className="num">{L('مرتجع', 'Returned')}</th>
                  {cashCols.map((c) => (
                    <th key={c.key} scope="col" className="num">{L(c.ar, c.en)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.courierRows.map((r) => (
                  <tr key={r.courierId}>
                    <td>{r.courier}{!r.active && <> <Badge tone="danger">{L('غير نشطة', 'Inactive')}</Badge></>}</td>
                    <td className="num">{r.shipments}</td>
                    <td className="num">{r.rejected}</td>
                    <td className="num">{r.returned}</td>
                    {cashCols.map((c) => (
                      <td key={c.key} className="num">{render(r, c.key)}</td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <td><strong>{L('الإجمالي', 'Total')}</strong></td>
                  <td className="num">{t.shipments}</td>
                  <td className="num">{t.rejected}</td>
                  <td className="num">{t.returned}</td>
                  {cashCols.map((c) => (
                    <td key={c.key} className="num">{render(t, c.key)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {data.truncated && <p className="field-help">{L('النتيجة مقتطعة عند حد الشحنات؛ الأرقام غير كاملة.', 'Results are capped at the shipment limit; figures are incomplete.')}</p>}
      </Card>

      <Card title={L('الأجور والرسوم', 'Fees and charges')}>
        {data.courierRows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{L('الشركة', 'Courier')}</th>
                  {feeCols.map((c) => (
                    <th key={c.key} scope="col" className="num">{L(c.ar, c.en)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.courierRows.map((r) => (
                  <tr key={r.courierId}>
                    <td>{r.courier}</td>
                    {feeCols.map((c) => (
                      <td key={c.key} className="num">{render(r, c.key)}</td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <td><strong>{L('الإجمالي', 'Total')}</strong></td>
                  {feeCols.map((c) => (
                    <td key={c.key} className="num">{render(t, c.key)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="field-help">
          {L('رسوم الشركة للمرفوض والمرتجع: تُحسب فقط في طريقة GROSS (تُدفع منفصلاً)، لأن طريقة NET لا تخصم شيئاً بدون تحصيل. رسم الإرجاع في الاتفاقية لا يُخصم في أي مسار معتمد، فلا يظهر هنا.', 'Rejected/returned courier fees count only under GROSS (paid separately); NET deducts nothing without a collection. The agreement return fee is not deducted in any approved path, so it does not appear here.')}
        </p>
      </Card>

      <Card title={L('فحوص المطابقة', 'Reconciliation checks')}>
        <ul className="stack">
          {data.checks.map((c) => (
            <li key={c.name}>
              {c.ok ? <Badge tone="ok">{L('سليم', 'OK')}</Badge> : <Badge tone="danger">{L('خطأ', 'Failed')}</Badge>} {c.name} <span className="muted">({c.detail})</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title={L('السجل', 'History')}>
        {data.history.length === 0 ? (
          <EmptyState>{L('لا توجد حركات تسوية في هذه الفترة.', 'No settlement activity in this period.')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{L('التاريخ', 'When')}</th>
                  <th scope="col">{L('الحركة', 'Event')}</th>
                  <th scope="col">{L('الشركة', 'Courier')}</th>
                  <th scope="col">{L('المرجع', 'Reference')}</th>
                  <th scope="col">{L('الطلب', 'Order')}</th>
                  <th scope="col">{L('التفاصيل', 'Detail')}</th>
                  <th scope="col" className="num">{L('المبلغ', 'Amount')}</th>
                </tr>
              </thead>
              <tbody>
                {data.history.map((e, idx) => (
                  <tr key={`${e.at}-${e.kind}-${idx}`}>
                    <td>{fmtDateTime(e.at, locale)}</td>
                    <td>{L(KIND_LABEL[e.kind].ar, KIND_LABEL[e.kind].en)}</td>
                    <td>{e.courier}</td>
                    <td className="code">{e.reference}</td>
                    <td className="code">{e.orderNumber ?? '—'}</td>
                    <td>{e.detail}</td>
                    <td className="num"><Money value={e.amount} locale={locale} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.historyTruncated && <p className="field-help">{L('يعرض أحدث 300 حركة. ضيّق المدة لرؤية المزيد.', 'Showing the latest 300 events. Narrow the range to see more.')}</p>}
      </Card>
    </section>
  );
}
