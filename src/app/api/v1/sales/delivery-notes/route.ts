import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createDeliveryNoteDraft, DN_SORT_KEYS, listDeliveryNotes, type DnListInput } from '@/modules/sales/delivery-notes';
import type { DeliveryNoteStatus } from '@prisma/client';

export const dynamic = 'force-dynamic';

const STATUSES = ['DRAFT', 'PREPARATION', 'COUNTING_PENDING', 'COUNTING', 'ISSUED', 'CANCELLED'] as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).default('');
const lineSchema = z.object({ orderItemId: z.string().uuid(), requestedQty: z.number().int().min(1).max(100000), lineNote: z.string().trim().max(300).nullable().optional() });
const createSchema = z.object({
  orderId: z.string().uuid(),
  lines: z.array(lineSchema).max(200).optional(),
  deliveryDate: day.nullable().optional(),
  generalNote: z.string().trim().max(1000).nullable().optional(),
  warehouseCode: z.string().trim().max(20).nullable().optional(),
});

/** Delivery notification register (DELIVERY_NOTE_VIEW): search, filters, sorting, pagination, counters. */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_VIEW);
  const sp = req.nextUrl.searchParams;
  const statuses = (sp.get('status') ?? '').split(',').map((s) => s.trim()).filter((s): s is DeliveryNoteStatus => (STATUSES as readonly string[]).includes(s));
  const sort = (DN_SORT_KEYS as readonly string[]).includes(sp.get('sort') ?? '') ? (sp.get('sort') as DnListInput['sort']) : 'deliveryNoteNumber';
  const input: DnListInput = {
    q: (sp.get('q') ?? '').trim().slice(0, 80),
    statuses,
    view: sp.get('view') === 'trash' ? 'trash' : 'active',
    channel: ['WHOLESALE', 'RETAIL'].includes(sp.get('channel') ?? '') ? (sp.get('channel') as string) : '',
    customerId: z.string().uuid().safeParse(sp.get('customerId') ?? '').success ? (sp.get('customerId') as string) : '',
    dateField: sp.get('dateField') === 'delivery' ? 'delivery' : 'issue',
    from: day.safeParse(sp.get('from') ?? '').data ?? '',
    to: day.safeParse(sp.get('to') ?? '').data ?? '',
    sort,
    dir: sp.get('dir') === 'asc' ? 'asc' : 'desc',
    page: Math.max(1, Number(sp.get('page') ?? 1) || 1),
    pageSize: Math.min(100, Math.max(10, Number(sp.get('pageSize') ?? 25) || 25)),
  };
  return ok(requestId, await listDeliveryNotes(actor, input));
});

/** Creates a draft from an issued sales order. Without lines, all remaining quantities are pre-filled. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.DELIVERY_NOTE_MANAGE);
  const body = await readJson(req, createSchema);
  const result = await createDeliveryNoteDraft(actor, {
    orderId: body.orderId,
    lines: body.lines?.map((l) => ({ orderItemId: l.orderItemId, requestedQty: l.requestedQty, lineNote: l.lineNote ?? null })),
    deliveryDate: body.deliveryDate || null,
    generalNote: body.generalNote ?? null,
    warehouseCode: body.warehouseCode ?? null,
  });
  return ok(requestId, result, { status: 201 });
});
