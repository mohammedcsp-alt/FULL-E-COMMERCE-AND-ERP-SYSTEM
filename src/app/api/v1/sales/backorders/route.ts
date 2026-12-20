import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { BACKORDER_STATUSES, listBackorders, recordBackorder } from '@/modules/sales/backorders';

export const dynamic = 'force-dynamic';

const createSchema = z.object({
  orderItemId: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
});

/** Records the unavailable quantity of one order line. Refuses lines with no shortfall. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.BACKORDER_MANAGE);
  const body = await readJson(req, createSchema);
  const bo = await recordBackorder(actor, body);
  return ok(requestId, { id: bo.id, backorderNumber: bo.backorderNumber, status: bo.status, qtyRequested: bo.qtyRequested }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.BACKORDER_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = (BACKORDER_STATUSES as readonly string[]).includes(sp.get('status') ?? '') ? (sp.get('status') as (typeof BACKORDER_STATUSES)[number]) : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  return ok(requestId, await listBackorders({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, page, pageSize: 25 }));
});
