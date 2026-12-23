import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { searchSalesSkus } from '@/modules/sales/sales-orders';

export const dynamic = 'force-dynamic';

const schema = z.object({
  customerId: z.string().uuid(),
  q: z.string().max(60).default(''),
  mode: z.enum(['all', 'name', 'sku', 'barcode']).default('all'),
  stock: z.enum(['all', 'available', 'out']).default('all'),
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const input = schema.parse(Object.fromEntries(req.nextUrl.searchParams));
  return ok(requestId, await searchSalesSkus(actor, input.customerId, input.q, input.mode, input.stock));
});
