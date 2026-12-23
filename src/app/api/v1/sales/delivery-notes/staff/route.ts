import { apiRoute, ok } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { listAssignableStaff } from '@/modules/sales/delivery-notes';

export const dynamic = 'force-dynamic';

/** Active staff accounts that can be assigned to a stage. */
export const GET = apiRoute(async (_req, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  return ok(requestId, await listAssignableStaff());
});
