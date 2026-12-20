import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { receiveReturn } from '@/modules/sales/returns';

export const dynamic = 'force-dynamic';

const schema = z.object({ receipts: z.array(z.object({ sku: z.string().trim().min(1).max(64), receivedQty: z.number().int().min(0).max(100000) })).min(1).max(200) });

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.RETURN_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const ret = await receiveReturn(actor, id, body.receipts);
  return ok(requestId, { id: ret.id, status: ret.status });
});
