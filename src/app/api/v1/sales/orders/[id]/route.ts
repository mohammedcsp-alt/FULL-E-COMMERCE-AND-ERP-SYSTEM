import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getSalesOrder, updateSalesOrderDraft } from '@/modules/sales/sales-orders';
import { draftSchema } from '../_schemas';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async (req: NextRequest, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_VIEW);
  const { id } = await ctx.params;
  const availability = req.nextUrl.searchParams.get('availability') === '1';
  return ok(requestId, await getSalesOrder(actor, id, { availability }));
});

export const PUT = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const { id } = await ctx.params;
  const body = await readJson(req, draftSchema);
  return ok(requestId, await updateSalesOrderDraft(actor, id, body));
});
