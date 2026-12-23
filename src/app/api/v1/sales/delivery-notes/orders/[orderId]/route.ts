import { z } from 'zod';
import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getOrderRemaining } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

/** Remaining quantities and order header for the delivery notification form. */
export const GET = apiRoute<{ orderId: string }>(async (_req, ctx: RouteContext<{ orderId: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  const { orderId } = await ctx.params;
  if (!z.string().uuid().safeParse(orderId).success) return ok(requestId, null);
  return ok(requestId, await getOrderRemaining(actor, orderId));
});
