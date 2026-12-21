import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { parseCountText, recordCounts } from '@/modules/inventory/counts';

export const dynamic = 'force-dynamic';

const schema = z.object({ text: z.string().min(1).max(50_000) });

/** Body: { text: "SKU,COUNTED_QTY" per line }. Counting is allowed for anyone except the opener of the session. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.INVENTORY_COUNT);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const result = await recordCounts(actor, id, parseCountText(body.text), clientIp(req));
  return ok(requestId, result);
});
