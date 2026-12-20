import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { requestPaymentReversal } from '@/modules/sales/payments';

export const dynamic = 'force-dynamic';

const schema = z.object({ reason: z.string().trim().min(3).max(500) });

/** Opens a maker–checker reversal request. The payment stays in effect until a second person approves. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PAYMENT_RECORD);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const p = await requestPaymentReversal(actor, id, body.reason);
  return ok(requestId, { id: p.id, status: p.status });
});
