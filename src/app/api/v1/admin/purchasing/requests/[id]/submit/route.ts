import { apiRoute, clientIp, ok, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { submitPurchaseRequest } from '@/modules/purchasing/requests';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const pr = await submitPurchaseRequest(actor, id, clientIp(req));
  return ok(requestId, { id: pr.id, status: pr.status });
});
