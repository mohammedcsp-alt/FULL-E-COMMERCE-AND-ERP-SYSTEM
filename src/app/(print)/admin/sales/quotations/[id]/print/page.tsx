import { PERMISSIONS } from '@/lib/rbac';
import { AppError } from '@/lib/errors';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { loadQuotationsForExport } from '@/modules/sales/quotations';
import { renderQuotationDocument } from '@/modules/sales/quotation-document';
import { QuotationPreview } from '@/app/admin/sales/_components/QuotationPreview';

export const dynamic = 'force-dynamic';

/**
 * Customer-facing preview (Arabic or English). Same renderer as the PDF and Excel exports.
 * Preview is audited as a quotation export. Availability and internal notes are never shown.
 */
export default async function QuotationPreviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.QUOTATION_VIEW, `/admin/sales/quotations/${id}/print`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) return <p>Not found</p>;
  const lang = sp.lang === 'en' ? 'en' : 'ar';
  let quotations;
  try {
    quotations = await loadQuotationsForExport(g.user, [id], 'html');
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_FOUND') return <p>Not found</p>;
    throw e;
  }
  const q = quotations[0];
  const html = renderQuotationDocument(quotations, lang);
  const qs = (l: string) => `ids=${id}&lang=${l}`;
  return (
    <QuotationPreview
      html={html}
      title={`${q.quotationNumber}`}
      lang={lang}
      pdfHref={`/api/v1/sales/quotations/export?format=pdf&${qs(lang)}`}
      xlsxHref={`/api/v1/sales/quotations/export?format=xlsx&${qs(lang)}`}
      backHref={`/admin/sales/quotations/${id}`}
      otherLangHref={`/admin/sales/quotations/${id}/print?lang=${lang === 'ar' ? 'en' : 'ar'}`}
    />
  );
}
