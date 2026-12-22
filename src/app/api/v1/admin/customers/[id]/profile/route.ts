import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { customerFieldsSchema, loadCustomerProfile, updateCustomer } from '@/modules/identity/customer-admin';

export const dynamic = 'force-dynamic';

/** CUST-GRID: full profile for the edit form. Requires customer.view. */
export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CUSTOMER_VIEW);
  const { id } = await ctx.params;
  return ok(requestId, await loadCustomerProfile(actor, id));
});

/** CUST-GRID: edit customer profile fields and contacts. Requires customer.edit_commercial. Phone and price level are not editable here. */
export const PATCH = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CUSTOMER_EDIT_COMMERCIAL);
  const { id } = await ctx.params;
  const body = await readJson(req, customerFieldsSchema);
  const updated = await updateCustomer(actor, id, body, { ip: clientIp(req) });
  return ok(requestId, updated);
});
