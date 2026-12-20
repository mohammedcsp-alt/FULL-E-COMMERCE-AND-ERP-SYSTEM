import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { submitCreditNote } from '@/modules/sales/credit-notes';

export const dynamic = 'force-dynamic';

/** Moves a draft to PENDING_APPROVAL and opens exactly one maker–checker request. */
export const POST = apiRoute<{ id: string }>(async (_req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.CREDIT_NOTE_MANAGE);
  const { id } = await ctx.params;
  const note = await submitCreditNote(actor, id);
  return ok(requestId, { id: note.id, status: note.status });
});
