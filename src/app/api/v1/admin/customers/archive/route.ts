import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { archiveSchema, setCustomersArchived } from '@/modules/identity/customer-admin';

export const dynamic = 'force-dynamic';

/** CUST-GRID: move customers to the deleted view (deleted: true) or restore them (deleted: false). Requires customer.delete. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CUSTOMER_DELETE);
  const body = await readJson(req, archiveSchema);
  const result = await setCustomersArchived(actor, body, { ip: clientIp(req) });
  return ok(requestId, result);
});
