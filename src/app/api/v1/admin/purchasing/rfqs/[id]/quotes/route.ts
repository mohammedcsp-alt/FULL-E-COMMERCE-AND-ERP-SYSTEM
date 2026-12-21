import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { recordRfqQuote } from '@/modules/purchasing/rfq';
import { parseRfqQuotesText } from '@/modules/purchasing/line-text';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  if (typeof body.quotesText === 'string') body.quotes = parseRfqQuotesText(body.quotesText);
  delete body.quotesText;
  const result = await recordRfqQuote(actor, id, body, clientIp(req));
  return ok(requestId, result, { status: 201 });
});
