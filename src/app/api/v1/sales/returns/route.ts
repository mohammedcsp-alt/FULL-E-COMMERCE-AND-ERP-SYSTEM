import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createReturnRequest, listReturns } from '@/modules/sales/returns';

export const dynamic = 'force-dynamic';

const createSchema = z.object({
  orderId: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
  lines: z.array(z.object({ sku: z.string().trim().min(1).max(64), qty: z.number().int().min(1).max(100000) })).min(1).max(200),
});

/** Request a return of delivered goods. Quantities cannot exceed what was invoiced and not already returned. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.RETURN_MANAGE);
  const body = await readJson(req, createSchema);
  const ret = await createReturnRequest(actor, body);
  return ok(requestId, { id: ret.id, returnNumber: ret.returnNumber, status: ret.status }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.RETURN_VIEW);
  const sp = req.nextUrl.searchParams;
  const allowed = ['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'RECEIVED', 'CLOSED'];
  const status = allowed.includes(sp.get('status') ?? '') ? (sp.get('status') as 'REQUESTED') : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  return ok(requestId, await listReturns({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, page, pageSize: 25 }));
});
