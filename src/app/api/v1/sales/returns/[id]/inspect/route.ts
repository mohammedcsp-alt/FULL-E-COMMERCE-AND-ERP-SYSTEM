import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { inspectReturn } from '@/modules/sales/returns';

export const dynamic = 'force-dynamic';

const schema = z.object({ decisions: z.array(z.object({ sku: z.string().trim().min(1).max(64), condition: z.enum(['GOOD', 'DAMAGED']) })).min(1).max(200) });

/** GOOD lines are restocked once; DAMAGED lines are scrapped. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.RETURN_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const ret = await inspectReturn(actor, id, body.decisions);
  return ok(requestId, { id: ret.id, status: ret.status });
});
