import { z } from 'zod';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { issueDeliveryNote } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

const schema = z.object({
  orderId: z.string().uuid(),
  lines: z.array(z.object({ sku: z.string().trim().min(1).max(64), qty: z.number().int().min(1).max(100000) })).min(1).max(200),
  courierName: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
});

/** Quick issue for a fully counted note (creates and issues in one step). Kept for the existing dispatch API. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const body = await readJson(req, schema);
  const dn = await issueDeliveryNote(actor, body);
  return ok(requestId, { id: dn.id, deliveryNoteNumber: dn.deliveryNoteNumber, status: dn.status }, { status: 201 });
});
