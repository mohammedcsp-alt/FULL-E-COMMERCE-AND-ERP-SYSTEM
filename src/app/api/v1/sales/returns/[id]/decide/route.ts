import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { decideReturn } from '@/modules/sales/returns';

export const dynamic = 'force-dynamic';

const schema = z.object({ approve: z.boolean(), reason: z.string().trim().min(3).max(500) });

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.RETURN_APPROVE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const ret = await decideReturn(actor, id, body);
  return ok(requestId, { id: ret.id, status: ret.status });
});
