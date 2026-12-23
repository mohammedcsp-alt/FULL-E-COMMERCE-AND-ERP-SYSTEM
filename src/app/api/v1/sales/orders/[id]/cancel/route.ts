import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { decideStaffCancellation, requestStaffCancellation } from '@/modules/sales/sales-orders';

export const dynamic = 'force-dynamic';

/** POST {reason} requests cancellation. POST {decide: true, approve, reason} is the second manager's decision. */
const schema = z.union([
  z.object({ reason: z.string().trim().min(3).max(300) }),
  z.object({ decide: z.literal(true), approve: z.boolean(), reason: z.string().trim().max(300).optional() }),
]);

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  if ('decide' in body) return ok(requestId, await decideStaffCancellation(actor, id, body.approve, body.reason ?? ''));
  return ok(requestId, await requestStaffCancellation(actor, id, body.reason));
});
