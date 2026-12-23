import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createSalesOrderDraft, listSalesOrders, SALES_ORDER_SORT_KEYS } from '@/modules/sales/sales-orders';
import { draftSchema } from './_schemas';

export const dynamic = 'force-dynamic';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const listSchema = z.object({
  view: z.enum(['active', 'archived']).default('active'),
  status: z.string().max(40).optional(),
  customerId: z.string().uuid().optional(),
  channel: z.string().max(20).optional(),
  deliveryNotice: z.enum(['any', 'with', 'without']).default('any'),
  dateField: z.enum(['issue', 'created', 'updated']).default('created'),
  from: z.string().regex(DAY).optional(),
  to: z.string().regex(DAY).optional(),
  q: z.string().max(80).optional(),
  sort: z.enum(SALES_ORDER_SORT_KEYS).default('createdAt' as never),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_VIEW);
  const sp = Object.fromEntries(req.nextUrl.searchParams);
  const input = listSchema.parse({ ...sp, sort: sp.sort ?? 'createdAt' });
  const result = await listSalesOrders(actor, { ...input, sort: input.sort as never });
  return ok(requestId, result);
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const body = await readJson(req, draftSchema);
  const created = await createSalesOrderDraft(actor, body);
  return ok(requestId, created, { status: 201 });
});
