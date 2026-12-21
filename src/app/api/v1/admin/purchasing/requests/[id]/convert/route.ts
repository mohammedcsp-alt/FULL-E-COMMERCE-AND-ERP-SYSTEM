import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson, type RouteContext } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { convertPurchaseRequestToRfq } from '@/modules/purchasing/rfq';
import { parseIdList } from '@/modules/purchasing/line-text';

export const dynamic = 'force-dynamic';

export const POST = apiRoute<{ id: string }>(async (req, ctx: RouteContext<{ id: string }>, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const { id } = await ctx.params;
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  if (typeof body.supplierIdsText === 'string') body.supplierIds = parseIdList(body.supplierIdsText);
  delete body.supplierIdsText;
  const rfq = await convertPurchaseRequestToRfq(actor, id, body, clientIp(req));
  return ok(requestId, { id: rfq.id, code: rfq.code }, { status: 201 });
});
