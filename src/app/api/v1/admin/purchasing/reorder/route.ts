import { apiRoute, ok } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { listReorderSuggestions } from '@/modules/purchasing/reorder';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async (_req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  return ok(requestId, await listReorderSuggestions(actor));
});
