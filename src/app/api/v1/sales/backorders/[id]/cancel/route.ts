import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { cancelBackorder } from '@/modules/sales/backorders';

export const dynamic = 'force-dynamic';

const schema = z.object({ reason: z.string().trim().min(3).max(500), expectedVersion: z.number().int().min(0).optional() });

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.BACKORDER_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const bo = await cancelBackorder(actor, id, body);
  return ok(requestId, { id: bo.id, status: bo.status, qtyCancelled: bo.qtyCancelled, version: bo.version });
});
