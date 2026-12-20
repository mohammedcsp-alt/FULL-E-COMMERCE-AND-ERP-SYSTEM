import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { decideApproval } from '@/modules/sales/approvals';

export const dynamic = 'force-dynamic';

const schema = z.object({
  approve: z.boolean(),
  reason: z.string().trim().min(3).max(500),
});

/** Checker decision. The server rejects a decision by the maker, and applies the effect in the same transaction. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.APPROVAL_DECIDE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const result = await decideApproval(actor, { requestId: id, approve: body.approve, reason: body.reason });
  return ok(requestId, result);
});
