import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { backorderHistory, getBackorder } from '@/modules/sales/backorders';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.BACKORDER_VIEW);
  const { id } = await ctx.params;
  const [detail, history] = await Promise.all([getBackorder(id), backorderHistory(id)]);
  return ok(requestId, { ...detail, history });
});
