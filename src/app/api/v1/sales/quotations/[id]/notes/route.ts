import { z } from 'zod';
import { apiRoute, ok, readJson, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { addQuotationNote } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const noteSchema = z.object({ body: z.string().trim().min(1).max(1000) });

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const { id } = await ctx.params;
  const body = await readJson(req, noteSchema);
  const note = await addQuotationNote(actor, id, body.body);
  return ok(requestId, { id: note.id }, { status: 201 });
});
