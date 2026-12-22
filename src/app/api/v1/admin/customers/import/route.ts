import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { importCustomersCsv } from '@/modules/identity/customer-admin';

export const dynamic = 'force-dynamic';

const importBodySchema = z.object({ csv: z.string().min(1).max(512 * 1024) });

/** CUST-GRID: import customers from CSV text. All-or-nothing validation; imported accounts start as REGISTERED. Requires customer.create. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CUSTOMER_CREATE);
  const body = await readJson(req, importBodySchema, 600 * 1024);
  const result = await importCustomersCsv(actor, body.csv, { ip: clientIp(req) });
  return ok(requestId, result);
});
