import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createQuotation, listQuotations } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const itemSchema = z.object({ skuId: z.string().uuid(), qty: z.number().int().min(1).max(100000) });
const createSchema = z.object({
  customerId: z.string().uuid(),
  items: z.array(itemSchema).min(1).max(200),
  validityDays: z.number().int().min(1).max(90).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  terms: z.string().trim().max(1000).nullable().optional(),
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const body = await readJson(req, createSchema);
  const q = await createQuotation(actor, body);
  return ok(requestId, { id: q.id, quotationNumber: q.quotationNumber, status: q.status }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED', 'CANCELLED'].includes(sp.get('status') ?? '') ? (sp.get('status') as 'DRAFT') : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  return ok(requestId, await listQuotations({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, page, pageSize: 25 }));
});
