import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { loadSalesOrdersForExport } from '@/modules/sales/sales-orders';
import { renderSalesOrderDocument } from '@/modules/sales/sales-order-document';
import { QuotationPreview } from '@/app/admin/sales/_components/QuotationPreview';

export const dynamic = 'force-dynamic';

/** Customer-facing sales order preview (same renderer as PDF and Excel). Preview is audited as an export. */
export default async function SalesOrderPreview({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.ORDER_VIEW, `/admin/sales/orders/${id}/print`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) return <p>Not found</p>;
  const lang = sp.lang === 'en' ? 'en' : 'ar';
  let orders;
  try {
    orders = await loadSalesOrdersForExport(g.user, [id], 'html');
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <p>Not found</p>;
    throw e;
  }
  const html = renderSalesOrderDocument(orders, lang);
  return (
    <QuotationPreview
      html={html}
      title={orders[0].orderNumber}
      lang={lang}
      pdfHref={`/api/v1/sales/orders/export?format=pdf&ids=${id}&lang=${lang}`}
      xlsxHref={`/api/v1/sales/orders/export?format=xlsx&ids=${id}&lang=${lang}`}
      backHref={`/admin/sales/orders/${id}`}
      otherLangHref={`/admin/sales/orders/${id}/print?lang=${lang === 'ar' ? 'en' : 'ar'}`}
    />
  );
}
