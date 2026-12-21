import { apiRoute, ok } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { scanParcel } from '@/modules/fulfillment/service';

export const dynamic = 'force-dynamic';

/** Barcode scanner lookup: GET ?code=PKG-XXXXXXXXXX. Read-only. */
export const GET = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const code = req.nextUrl.searchParams.get('code') ?? '';
  return ok(requestId, await scanParcel(actor, code));
});
