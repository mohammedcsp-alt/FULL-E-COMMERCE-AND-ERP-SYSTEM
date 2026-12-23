import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { requestOrderDiscountOverride } from '@/modules/sales/sales-orders';

export const dynamic = 'force-dynamic';

/** Requests a manager-approved order discount above the limit. The approver is a different user, decided in the approvals queue. */
const schema = z.object({ percent: z.number().int().min(1).max(100), reason: z.string().trim().min(3).max(300) });

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  return ok(requestId, await requestOrderDiscountOverride(actor, id, body.percent, body.reason), { status: 201 });
});
