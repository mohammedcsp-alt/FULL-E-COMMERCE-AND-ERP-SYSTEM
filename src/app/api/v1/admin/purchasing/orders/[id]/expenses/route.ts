import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { z } from 'zod';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { addPurchaseExpense } from '@/modules/purchasing/orders';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = await readJson(req, z.any());
  const expense = await addPurchaseExpense(actor, id, body, clientIp(req));
  return ok(requestId, { id: expense.id, amountIqd: expense.amountIqd.toString() }, { status: 201 });
});
