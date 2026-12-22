import type { NextRequest } from 'next/server';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { errors } from '@/lib/errors';
import { createCustomer, customerCreateSchema, listCustomersForGrid, listQuerySchema } from '@/modules/identity/customer-admin';

export const dynamic = 'force-dynamic';

/** ADM-04 / CUST-GRID: customer list with view, status, category, date, sort and pagination filters. Requires customer.view. */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CUSTOMER_VIEW);
  const sp = req.nextUrl.searchParams;
  const parsed = listQuerySchema.safeParse({
    view: sp.get('view') ?? undefined,
    q: (sp.get('q') ?? '').slice(0, 80),
    status: sp.get('status') || undefined,
    categoryId: sp.get('categoryId') || undefined,
    dateField: sp.get('dateField') ?? undefined,
    from: sp.get('from') || undefined,
    to: sp.get('to') || undefined,
    fromTime: sp.get('fromTime') || undefined,
    toTime: sp.get('toTime') || undefined,
    sort: sp.get('sort') ?? undefined,
    dir: sp.get('dir') ?? undefined,
    page: sp.get('page') ?? undefined,
    pageSize: sp.get('pageSize') ?? undefined,
  });
  if (!parsed.success) throw errors.validation(parsed.error.issues[0]?.message ?? 'Invalid filter');
  const { items, total } = await listCustomersForGrid(actor, parsed.data);
  return ok(requestId, { items }, { meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total } });
});

/** CUST-GRID: create a customer account from the "+" form. Requires customer.create. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CUSTOMER_CREATE);
  const body = await readJson(req, customerCreateSchema);
  const created = await createCustomer(actor, body, { ip: clientIp(req) });
  return ok(requestId, created, { status: 201 });
});
