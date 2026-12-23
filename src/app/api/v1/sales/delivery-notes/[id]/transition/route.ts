import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { transitionDeliveryNote } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

const schema = z.object({
  to: z.enum(['PREPARATION', 'COUNTING_PENDING', 'COUNTING', 'ISSUED']),
  reason: z.string().trim().max(500).nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
});

/** Workflow action. Idempotent: repeating the current target returns the note unchanged. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const { note, replayed } = await transitionDeliveryNote(actor, id, body.to, { reason: body.reason ?? null, assigneeId: body.assigneeId ?? null });
  return ok(requestId, { id: note.id, status: note.status, version: note.version, replayed });
});
