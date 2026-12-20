import { NextResponse, type NextRequest } from 'next/server';
import { apiRoute } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { toCsv } from '@/lib/export-safe';
import { BACKORDER_STATUSES, listBackorders } from '@/modules/sales/backorders';

export const dynamic = 'force-dynamic';

const EXPORT_LIMIT = 5000;
const HEADERS = ['backorderNumber', 'status', 'orderNumber', 'sku', 'skuName', 'qtyRequested', 'qtyAllocated', 'qtyFulfilled', 'qtyCancelled', 'outstanding', 'priority', 'partialConsent', 'createdAt'];

/** CSV (UTF-8 with BOM) of the backorders matching the current filter. Refuses exports above the row limit. */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.BACKORDER_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = (BACKORDER_STATUSES as readonly string[]).includes(sp.get('status') ?? '') ? (sp.get('status') as (typeof BACKORDER_STATUSES)[number]) : '';
  const result = await listBackorders({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, page: 1, pageSize: EXPORT_LIMIT });
  if (result.total > result.items.length) throw errors.validation(`Export is limited to ${EXPORT_LIMIT} rows. Narrow the filter.`);
  const csv = toCsv(HEADERS, result.items.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })));
  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="backorders-${stamp}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Request-Id': requestId,
    },
  });
});
