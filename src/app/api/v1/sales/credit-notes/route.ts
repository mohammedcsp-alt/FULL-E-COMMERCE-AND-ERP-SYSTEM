import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { createCreditNoteDraft, listCreditNotes } from '@/modules/sales/credit-notes';

export const dynamic = 'force-dynamic';

const createSchema = z.object({
  invoiceId: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
  lines: z
    .array(z.object({ sku: z.string().trim().min(1).max(64), qty: z.number().int().min(1).max(100000), amount: z.string().regex(/^\d{1,12}$/, 'Whole IQD amount') }))
    .min(1)
    .max(100),
});

/** Create a draft credit note against one issued invoice revision. Posting requires a second person's approval. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CREDIT_NOTE_MANAGE);
  const body = await readJson(req, createSchema);
  const idem = req.headers.get('Idempotency-Key')?.trim();
  const note = await createCreditNoteDraft(actor, { ...body, idempotencyKey: idem && idem.length <= 100 ? idem : undefined });
  return ok(requestId, { id: note.id, creditNoteNumber: note.creditNoteNumber, status: note.status }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.CREDIT_NOTE_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = ['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REJECTED'].includes(sp.get('status') ?? '') ? (sp.get('status') as 'DRAFT') : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const result = await listCreditNotes({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, page, pageSize: 25 });
  return ok(requestId, result);
});
