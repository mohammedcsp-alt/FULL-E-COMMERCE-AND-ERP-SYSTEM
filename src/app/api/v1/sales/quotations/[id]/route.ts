import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getQuotation, updateDraftQuotation } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const updateSchema = z.object({
  items: z
    .array(z.object({ skuId: z.string().uuid(), qty: z.number().int().min(1).max(100000), discountPct: z.number().int().min(0).max(100).optional(), note: z.string().trim().max(300).nullable().optional() }))
    .min(1)
    .max(200),
  validityDays: z.number().int().min(1).max(90).optional(),
  issueDate: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  terms: z.string().trim().max(1000).nullable().optional(),
});

export const GET = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_VIEW);
  const { id } = await ctx.params;
  return ok(requestId, await getQuotation(id));
});

export const PUT = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, updateSchema);
  const q = await updateDraftQuotation(actor, id, body);
  return ok(requestId, { id: q.id, status: q.status, version: q.version });
});
