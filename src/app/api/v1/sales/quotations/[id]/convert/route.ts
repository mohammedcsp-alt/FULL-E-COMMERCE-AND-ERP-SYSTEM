import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { convertQuotation } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const schema = z.object({ addressId: z.string().uuid(), note: z.string().trim().max(500).nullable().optional() });

/** Converts an accepted, unexpired quotation. Prices and stock are revalidated; a second conversion is refused. */
export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_CONVERT);
  const { id } = await ctx.params;
  const body = await readJson(req, schema);
  const order = await convertQuotation(actor, id, { addressId: body.addressId, note: body.note ?? null });
  return ok(requestId, { orderId: order.id, orderNumber: order.orderNumber }, { status: 201 });
});
