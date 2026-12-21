import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { recordParcelScan, scanParcel } from '@/modules/fulfillment/service';

export const dynamic = 'force-dynamic';

/** Barcode scanner lookup: GET ?code=PKG-XXXXXXXXXX. Read-only. */
export const GET = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const code = req.nextUrl.searchParams.get('code') ?? '';
  return ok(requestId, await scanParcel(actor, code));
});

/** Handover-station scan: records that a parcel was physically scanned. Repeat scans are harmless no-ops. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = await readJson(req, z.object({ code: z.string().trim().min(1).max(32) }));
  return ok(requestId, await recordParcelScan(actor, body.code, clientIp(req)));
});
