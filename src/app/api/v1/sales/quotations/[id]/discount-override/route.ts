import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { requestDiscountOverride } from '@/modules/sales/discounts';

export const dynamic = 'force-dynamic';

const schema = z.object({
  percent: z.number().int().min(1).max(100),
  reason: z.string().trim().min(3).max(500),
});

/** Asks a second person to approve a discount above 10%. Returns the pending approval; no price changes here. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const result = await requestDiscountOverride(actor, { quotationId: id, percent: body.percent, reason: body.reason });
  const status = result.status === 'PENDING' ? 'PENDING_APPROVAL' : result.status;
  return ok(requestId, { approvalId: result.approvalId, status, replayed: result.replayed }, { status: result.replayed ? 200 : 201 });
});
