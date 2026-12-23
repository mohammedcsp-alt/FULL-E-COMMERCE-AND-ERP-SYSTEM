import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { archiveQuotation } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const { id } = await ctx.params;
  await archiveQuotation(actor, id);
  return ok(requestId, { id, archived: true });
});
