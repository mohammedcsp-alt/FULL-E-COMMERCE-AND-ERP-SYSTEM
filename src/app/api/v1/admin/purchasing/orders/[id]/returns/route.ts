import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { requestPurchaseReturn } from '@/modules/purchasing/returns';
import { parseReturnLinesText } from '@/modules/purchasing/line-text';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  if (typeof body.linesText === 'string') body.lines = parseReturnLinesText(body.linesText);
  delete body.linesText;
  const ret = await requestPurchaseReturn(actor, id, body, clientIp(req));
  return ok(requestId, { id: ret.id, code: ret.code, status: ret.status, approvalRequestId: ret.approvalRequestId }, { status: 202 });
});
