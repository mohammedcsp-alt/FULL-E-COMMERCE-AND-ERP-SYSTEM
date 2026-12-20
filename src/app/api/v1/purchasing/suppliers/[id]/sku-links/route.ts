import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { linkSupplierSku, skuLinkSchema } from '@/modules/purchasing/suppliers';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PURCHASE_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, skuLinkSchema);
  const link = await linkSupplierSku(actor, id, body);
  return ok(requestId, { id: link.id, skuId: link.skuId }, { status: 201 });
});
