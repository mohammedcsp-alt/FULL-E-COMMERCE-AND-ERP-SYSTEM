import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getSupplier, supplierUpdateSchema, updateSupplier } from '@/modules/purchasing/suppliers';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PURCHASE_VIEW);
  const { id } = await ctx.params;
  return ok(requestId, await getSupplier(actor, id));
});

export const PATCH = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PURCHASE_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, supplierUpdateSchema);
  const s = await updateSupplier(actor, id, body);
  return ok(requestId, { id: s.id, status: s.status });
});
