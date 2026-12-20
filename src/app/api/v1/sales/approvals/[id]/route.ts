import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getApprovalRequest } from '@/modules/sales/approvals';

export const dynamic = 'force-dynamic';

/** One approval request. Requires `approval.decide`. */
export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.APPROVAL_DECIDE);
  const { id } = await ctx.params;
  return ok(requestId, await getApprovalRequest(id));
});
