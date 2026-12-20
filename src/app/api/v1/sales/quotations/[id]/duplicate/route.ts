import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { duplicateQuotation } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

/** New draft re-priced at the customer's current tier. The original is kept unchanged. */
export const POST = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const { id } = await ctx.params;
  const copy = await duplicateQuotation(actor, id);
  return ok(requestId, { id: copy.id, quotationNumber: copy.quotationNumber }, { status: 201 });
});
