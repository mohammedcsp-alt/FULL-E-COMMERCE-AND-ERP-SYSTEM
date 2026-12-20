import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { DELIVERY_OUTCOMES, recordDeliveryOutcome } from '@/modules/accounting/delivery-outcome';

export const dynamic = 'force-dynamic';

const schema = z.object({ outcome: z.enum(DELIVERY_OUTCOMES), reason: z.string().trim().min(3).max(500) });

/** Records the courier's delivery outcome once. Does not change stock or money. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.FULFILLMENT_HANDOVER);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const s = await recordDeliveryOutcome(actor, id, body.outcome, body.reason);
  return ok(requestId, { id: s.id, deliveryStatus: s.deliveryStatus });
});
