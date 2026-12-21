import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { supplierBalance } from '@/modules/purchasing/payables';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  return ok(requestId, await supplierBalance(actor, id));
});
