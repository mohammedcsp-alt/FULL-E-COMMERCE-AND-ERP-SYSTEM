import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { transitionQuotation } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const schema = z.object({
  action: z.enum(['send', 'accept', 'reject', 'cancel']),
  reason: z.string().trim().max(500).nullable().optional(),
});

/** Send, record acceptance or rejection, or cancel. The state machine is enforced in the service. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const q = await transitionQuotation(actor, id, body.action, { reason: body.reason ?? null });
  return ok(requestId, { id: q.id, status: q.status, version: q.version });
});
