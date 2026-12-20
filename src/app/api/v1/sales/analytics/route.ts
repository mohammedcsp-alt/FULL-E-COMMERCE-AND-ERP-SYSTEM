import type { NextRequest } from 'next/server';
import { apiRoute, ok } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { buildSalesAnalytics, parseAnalyticsFilter } from '@/modules/sales/analytics';

export const dynamic = 'force-dynamic';

/**
 * Sales analytics (V3.4, D-SAL-08). Requires report.view. Cost, gross profit and margin keys are present only with
 * analytics.cost.view; they are omitted (not nulled) for other users.
 */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.REPORT_VIEW);
  const filter = parseAnalyticsFilter(req.nextUrl.searchParams);
  return ok(requestId, await buildSalesAnalytics(filter, actor.permissions));
});
