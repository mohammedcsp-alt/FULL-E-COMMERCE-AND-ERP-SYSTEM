import type { NextRequest } from 'next/server';
import { apiRoute, ok } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { searchQuotableSkus } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const sp = req.nextUrl.searchParams;
  const customerId = sp.get('customerId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) return ok(requestId, []);
  return ok(requestId, await searchQuotableSkus(actor, customerId, sp.get('q') ?? ''));
});
