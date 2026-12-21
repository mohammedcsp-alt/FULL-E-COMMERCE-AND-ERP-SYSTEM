import { apiRoute, clientIp, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { closeStockCount } from '@/modules/inventory/counts';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.INVENTORY_COUNT_MANAGE);
  const { id } = await ctx.params;
  return ok(requestId, await closeStockCount(actor, id, clientIp(req)));
});
