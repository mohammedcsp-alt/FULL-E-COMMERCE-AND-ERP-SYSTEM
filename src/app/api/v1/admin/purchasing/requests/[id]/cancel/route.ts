import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { cancelPurchaseRequest } from '@/modules/purchasing/requests';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = await readJson(req, z.object({ reason: z.string().trim().min(3).max(500) }));
  const pr = await cancelPurchaseRequest(actor, id, body.reason, clientIp(req));
  return ok(requestId, { id: pr.id, status: pr.status });
});
