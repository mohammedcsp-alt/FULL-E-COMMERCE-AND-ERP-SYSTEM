import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getDeliveryNote, updateDeliveryNoteDraft } from '@/modules/sales/delivery-notes';
import { loadRelatedOperations } from '@/modules/sales/delivery-note-links';

export const dynamic = 'force-dynamic';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const updateSchema = z.object({
  lines: z.array(z.object({ orderItemId: z.string().uuid(), requestedQty: z.number().int().min(1).max(100000), lineNote: z.string().trim().max(300).nullable().optional() })).min(1).max(200),
  deliveryDate: day,
  generalNote: z.string().trim().max(1000).nullable().optional(),
  warehouseCode: z.string().trim().max(20).nullable().optional(),
});

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  const { id } = await ctx.params;
  const note = await getDeliveryNote(actor, id);
  return ok(requestId, { ...note, related: await loadRelatedOperations(actor, note.order.id) });
});

/** Edits a draft only. Issued and in-progress notes change through their workflow actions. */
export const PUT = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, updateSchema);
  const result = await updateDeliveryNoteDraft(actor, id, {
    lines: body.lines.map((l) => ({ orderItemId: l.orderItemId, requestedQty: l.requestedQty, lineNote: l.lineNote ?? null })),
    deliveryDate: body.deliveryDate ?? null,
    generalNote: body.generalNote ?? null,
    warehouseCode: body.warehouseCode ?? null,
  });
  return ok(requestId, result);
});
