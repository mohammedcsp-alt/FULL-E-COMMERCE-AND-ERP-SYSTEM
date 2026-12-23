import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { apiRoute } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { errors } from '@/lib/errors';
import { htmlToPdf } from '@/lib/pdf';
import { loadSalesOrdersForExport } from '@/modules/sales/sales-orders';
import { renderSalesOrderDocument } from '@/modules/sales/sales-order-document';
import { salesOrdersWorkbook } from '@/modules/sales/sales-order-export';

export const dynamic = 'force-dynamic';

const querySchema = z.object({
  ids: z.string().min(1).max(10000),
  format: z.enum(['pdf', 'xlsx', 'html']),
  lang: z.enum(['ar', 'en']).default('ar'),
});

/** Customer-facing PDF / Excel / HTML of sales orders (ORDER_VIEW). Each export is audited. Never cached. */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_VIEW);
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) throw errors.validation('Invalid export request');
  const { format, lang } = parsed.data;
  const ids = parsed.data.ids.split(',').map((s) => s.trim()).filter(Boolean);
  const uuid = z.string().uuid();
  if (ids.length === 0 || ids.length > 200 || ids.some((id) => !uuid.safeParse(id).success)) throw errors.validation('Select 1 to 200 valid sales order identifiers');
  const orders = await loadSalesOrdersForExport(actor, ids, format);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const base = orders.length === 1 ? orders[0].orderNumber : `sales-orders-${orders.length}`;
  const common = { 'Cache-Control': 'private, no-store', 'X-Request-Id': requestId };
  if (format === 'html') {
    return new NextResponse(renderSalesOrderDocument(orders, lang), {
      status: 200,
      headers: { ...common, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" },
    });
  }
  if (format === 'pdf') {
    const pdf = await htmlToPdf(renderSalesOrderDocument(orders, lang));
    return new NextResponse(new Uint8Array(pdf), { status: 200, headers: { ...common, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${base}-${lang}-${stamp}.pdf"` } });
  }
  const xlsx = await salesOrdersWorkbook(orders, lang);
  return new NextResponse(new Uint8Array(xlsx), {
    status: 200,
    headers: { ...common, 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${base}-${lang}-${stamp}.xlsx"` },
  });
});
