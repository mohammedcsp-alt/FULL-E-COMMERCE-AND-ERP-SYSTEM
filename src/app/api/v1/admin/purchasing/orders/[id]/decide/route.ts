import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { decidePurchaseOrder } from '@/modules/purchasing/orders';

export const dynamic = 'force-dynamic';

const schema = z.object({ approve: z.boolean(), reason: z.string().trim().min(3).max(500) });

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const po = await decidePurchaseOrder(actor, id, body, clientIp(req));
  return ok(requestId, { id: po.id, status: po.status });
});
