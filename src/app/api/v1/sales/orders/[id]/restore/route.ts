import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { restoreSalesOrder } from '@/modules/sales/sales-orders';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const { id } = await ctx.params;
  return ok(requestId, await restoreSalesOrder(actor, id));
});
