import { z } from 'zod';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { setDeliveryNoteArchived } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

const schema = z.object({ ids: z.array(z.string().uuid()).min(1).max(200), action: z.enum(['trash', 'restore']) });

/** Bulk trash or restore. Issued and cancelled notes are skipped and reported, never trashed. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const body = await readJson(req, schema);
  return ok(requestId, await setDeliveryNoteArchived(actor, body.ids, body.action === 'trash'));
});
