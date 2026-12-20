import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getDeliveryNote } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  const { id } = await ctx.params;
  return ok(requestId, await getDeliveryNote(id));
});
