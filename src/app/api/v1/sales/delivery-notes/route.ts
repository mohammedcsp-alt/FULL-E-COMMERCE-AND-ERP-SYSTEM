import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { issueDeliveryNote, listDeliveryNotes } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

const issueSchema = z.object({
  orderId: z.string().uuid(),
  lines: z
    .array(z.object({ sku: z.string().trim().min(1).max(64), qty: z.number().int().min(1).max(100000) }))
    .min(1)
    .max(200),
  courierName: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
});

/** Issue a delivery note (quantities and recipient only, never prices). Quantities cannot exceed what remains invoiced. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const body = await readJson(req, issueSchema);
  const dn = await issueDeliveryNote(actor, body);
  return ok(requestId, { id: dn.id, deliveryNoteNumber: dn.deliveryNoteNumber, status: dn.status }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = sp.get('status') === 'ISSUED' || sp.get('status') === 'CANCELLED' ? sp.get('status') : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const result = await listDeliveryNotes({ q: (sp.get('q') ?? '').trim().slice(0, 80), status: status as '', page, pageSize: 25 });
  return ok(requestId, result);
});
