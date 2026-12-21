import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { awardRfq, rfqAwardSchema } from '@/modules/purchasing/rfq';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = await readJson(req, rfqAwardSchema);
  const result = await awardRfq(actor, id, body, clientIp(req));
  return ok(requestId, result, { status: 201 });
});
