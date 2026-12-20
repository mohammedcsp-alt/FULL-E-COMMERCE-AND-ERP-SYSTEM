import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { cancelDeliveryNote } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

const cancelSchema = z.object({ reason: z.string().trim().min(3).max(500) });

/** Cancels an issued delivery note and releases its quantities for a replacement note. Notes are never deleted. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, cancelSchema);
  const dn = await cancelDeliveryNote(actor, id, body.reason);
  return ok(requestId, { id: dn.id, status: dn.status });
});
