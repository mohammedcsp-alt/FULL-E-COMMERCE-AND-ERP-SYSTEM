import { apiRoute, ok, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser, requireUser } from '@/lib/session';
import { getCustomerStatement, statementRangeFromParams } from '@/modules/sales/customer-statement';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Consolidated customer statement as JSON (ISSUE B). Needs payment.view or finance.view. */
export const GET = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = requireUser(await getCurrentUser());
  const { id } = await ctx.params;
  if (!UUID.test(id)) throw errors.validation('Invalid customer id');
  const range = statementRangeFromParams(req.nextUrl.searchParams);
  return ok(requestId, await getCustomerStatement(actor, id, range));
});
