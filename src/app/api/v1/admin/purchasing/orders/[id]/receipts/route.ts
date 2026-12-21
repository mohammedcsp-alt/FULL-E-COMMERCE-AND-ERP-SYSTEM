import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { z } from 'zod';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { parseReceiptText, postGoodsReceipt } from '@/modules/purchasing/receipts';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  // The form sends text (LINE,RECEIVED,REJECTED,DAMAGED per line); the API also accepts a lines array.
  if (typeof body.text === 'string') body.lines = parseReceiptText(body.text);
  delete body.text;
  const result = await postGoodsReceipt(actor, id, body, clientIp(req));
  return ok(requestId, result, { status: result.replayed ? 200 : 201 });
});
