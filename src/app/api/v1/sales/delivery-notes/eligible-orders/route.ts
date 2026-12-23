import { apiRoute, ok } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { listEligibleOrders } from '@/modules/sales/delivery-notes';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

/** Issued sales orders that still have quantity to deliver. */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  return ok(requestId, await listEligibleOrders(actor, (req.nextUrl.searchParams.get('q') ?? '').slice(0, 80)));
});
