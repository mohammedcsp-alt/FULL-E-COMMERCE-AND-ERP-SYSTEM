import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { requestStockAdjustment, stockAdjustRequestSchema } from '@/modules/inventory/stock-adjust';

export const dynamic = 'force-dynamic';

/**
 * Manual stock adjustment (ADM-08). Every change requires maker-checker: this route only CREATES an approval request.
 * No stock, valuation or movement is written here. A different inventory.adjust holder approves it at /admin/approvals.
 */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.INVENTORY_ADJUST);
  const { id } = await ctx.params;
  const body = await readJson(req, stockAdjustRequestSchema);
  const result = await requestStockAdjustment(actor, id, body);
  return ok(requestId, result, { status: 202 });
});
