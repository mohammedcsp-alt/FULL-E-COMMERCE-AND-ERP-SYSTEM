import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getStockCount } from '@/modules/inventory/counts';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.INVENTORY_VIEW);
  const { id } = await ctx.params;
  const count = await getStockCount(id);
  if (!count) throw errors.notFound('Stock count not found');
  return ok(requestId, {
    id: count.id,
    code: count.code,
    status: count.status,
    note: count.note,
    openedAt: count.openedAt,
    closedAt: count.closedAt,
    approvalRequestId: count.approvalRequestId,
    lines: count.lines.map((l) => ({
      skuId: l.skuId,
      sku: l.sku.sku,
      nameEn: l.sku.nameEn,
      expectedQty: l.expectedQty,
      countedQty: l.countedQty,
      variance: l.countedQty === null ? null : l.countedQty - l.expectedQty,
      countedAt: l.countedAt,
      adjusted: l.adjustedAt !== null,
    })),
  });
});
