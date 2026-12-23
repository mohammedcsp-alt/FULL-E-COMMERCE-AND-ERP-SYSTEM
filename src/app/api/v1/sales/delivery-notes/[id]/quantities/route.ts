import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { updateDeliveryNoteQuantities } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

const schema = z.object({
  lines: z.array(z.object({
    id: z.string().uuid(),
    preparedQty: z.number().int().min(0).max(100000).optional(),
    countedQty: z.number().int().min(0).max(100000).optional(),
    lineNote: z.string().trim().max(300).nullable().optional(),
  })).min(1).max(200),
});

/** Prepared quantities during preparation; counted quantities during counting. Reserved stock limits preparation. */
export const PUT = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  return ok(requestId, await updateDeliveryNoteQuantities(actor, id, body.lines));
});
