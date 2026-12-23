import { z } from 'zod';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { bulkSalesOrderAction, SALES_BULK_ACTIONS } from '@/modules/sales/sales-orders';

export const dynamic = 'force-dynamic';

const schema = z.object({ action: z.enum(SALES_BULK_ACTIONS), ids: z.array(z.string().uuid()).min(1).max(200) });

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const body = await readJson(req, schema);
  return ok(requestId, await bulkSalesOrderAction(actor, body));
});
