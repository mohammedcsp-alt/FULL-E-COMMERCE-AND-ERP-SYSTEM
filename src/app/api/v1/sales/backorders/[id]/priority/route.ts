import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { setPriority } from '@/modules/sales/backorders';

export const dynamic = 'force-dynamic';

const schema = z.object({
  priority: z.number().int().min(-100).max(100),
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.number().int().min(0).optional(),
});

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.BACKORDER_PRIORITIZE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const bo = await setPriority(actor, id, body);
  return ok(requestId, { id: bo.id, priority: bo.priority, version: bo.version });
});
