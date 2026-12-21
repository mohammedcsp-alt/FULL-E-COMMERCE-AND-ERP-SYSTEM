import { apiRoute, clientIp, ok, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { submitPurchaseOrder } from '@/modules/purchasing/orders';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const po = await submitPurchaseOrder(actor, id, clientIp(req));
  return ok(requestId, { id: po.id, status: po.status });
});
