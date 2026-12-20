import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createSupplier, listSuppliers, supplierInputSchema } from '@/modules/purchasing/suppliers';

export const dynamic = 'force-dynamic';

const STATUS_FILTER = ['ACTIVE', 'INACTIVE'] as const;

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PURCHASE_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = (STATUS_FILTER as readonly string[]).includes(sp.get('status') ?? '') ? (sp.get('status') as (typeof STATUS_FILTER)[number]) : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  return ok(requestId, await listSuppliers(actor, { q: (sp.get('q') ?? '').slice(0, 80), status, page, pageSize: 25 }));
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PURCHASE_MANAGE);
  const body = await readJson(req, supplierInputSchema);
  const s = await createSupplier(actor, body);
  return ok(requestId, { id: s.id, supplierNumber: s.supplierNumber }, { status: 201 });
});
