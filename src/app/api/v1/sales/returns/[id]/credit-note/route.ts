import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { draftCreditNoteForReturn } from '@/modules/sales/returns';

export const dynamic = 'force-dynamic';

/** Drafts (never posts) a credit note from received quantities. Posting still needs a second person's approval. */
export const POST = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CREDIT_NOTE_MANAGE);
  const { id } = await ctx.params;
  const note = await draftCreditNoteForReturn(actor, id);
  return ok(requestId, { id: note.id, creditNoteNumber: note.creditNoteNumber, status: note.status }, { status: 201 });
});
