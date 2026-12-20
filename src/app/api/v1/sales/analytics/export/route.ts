import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { apiRoute } from '@/lib/api';
import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { buildSalesAnalytics, parseAnalyticsFilter, toSalesAnalyticsCsv } from '@/modules/sales/analytics';

export const dynamic = 'force-dynamic';

/**
 * CSV export of the same analytics as the JSON view, with the same filters and the same permission rules
 * (report.view; cost columns only with analytics.cost.view). UTF-8 with BOM, one section per table.
 */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.REPORT_EXPORT);
  const filter = parseAnalyticsFilter(req.nextUrl.searchParams);
  const data = await buildSalesAnalytics(filter, actor.permissions);
  const csv = toSalesAnalyticsCsv(data);
  const includesCost = actor.permissions.has(PERMISSIONS.ANALYTICS_COST_VIEW);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  await db.$transaction((tx) =>
    writeAudit(tx, {
      actorId: actor.id,
      action: 'sales.analytics.export',
      entityType: 'report',
      entityId: 'sales-analytics',
      after: { productCount: data.productCount, customerRows: data.customers.length, includesCost, filters: data.filter },
    }),
  );
  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sales-analytics-${stamp}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Request-Id': requestId,
    },
  });
});
