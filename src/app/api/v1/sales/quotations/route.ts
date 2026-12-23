import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createQuotation, listQuotations, QUOTATION_SORT_KEYS, type QuotationSortKey } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED', 'CANCELLED'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const itemSchema = z.object({
  skuId: z.string().uuid(),
  qty: z.number().int().min(1).max(100000),
  discountPct: z.number().int().min(0).max(100).optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const createSchema = z.object({
  customerId: z.string().uuid(),
  items: z.array(itemSchema).min(1).max(200),
  validityDays: z.number().int().min(1).max(90).optional(),
  issueDate: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  terms: z.string().trim().max(1000).nullable().optional(),
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const body = await readJson(req, createSchema);
  const q = await createQuotation(actor, body);
  return ok(requestId, { id: q.id, quotationNumber: q.quotationNumber, publicId: q.publicId, status: q.status }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = (STATUSES as readonly string[]).includes(sp.get('status') ?? '') ? (sp.get('status') as (typeof STATUSES)[number]) : '';
  const customerId = /^[0-9a-f-]{36}$/i.test(sp.get('customerId') ?? '') ? (sp.get('customerId') as string) : '';
  const view = sp.get('view') === 'archived' ? 'archived' : 'active';
  const dateField = sp.get('dateField') === 'created' ? 'created' : sp.get('dateField') === 'updated' ? 'updated' : 'issue';
  const from = DAY.test(sp.get('from') ?? '') ? (sp.get('from') as string) : '';
  const to = DAY.test(sp.get('to') ?? '') ? (sp.get('to') as string) : '';
  const sortParam = sp.get('sort') ?? '';
  const sort: QuotationSortKey = (QUOTATION_SORT_KEYS as readonly string[]).includes(sortParam) ? (sortParam as QuotationSortKey) : 'createdAt';
  const dir = sp.get('dir') === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') ?? 25) || 25));
  return ok(requestId, await listQuotations({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, customerId, view, dateField, from, to, sort, dir, page, pageSize }));
});
