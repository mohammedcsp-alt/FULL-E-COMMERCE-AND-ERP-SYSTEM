import { apiRoute, clientIp, ok } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { createRequestFromSuggestions } from '@/modules/purchasing/reorder';

export const dynamic = 'force-dynamic';

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const pr = await createRequestFromSuggestions(actor, clientIp(req));
  return ok(requestId, { id: pr.id, code: pr.code, status: pr.status }, { status: 201 });
});
