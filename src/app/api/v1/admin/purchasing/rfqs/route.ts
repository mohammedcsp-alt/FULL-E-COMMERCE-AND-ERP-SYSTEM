import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { createRfq, listRfqs } from '@/modules/purchasing/rfq';
import { parseIdList, parseRfqLinesText } from '@/modules/purchasing/line-text';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') ?? 25) || 25));
  const { rows, total } = await listRfqs(actor, { page, pageSize });
  return ok(requestId, rows.map((r) => ({ id: r.id, code: r.code, status: r.status, lines: r._count.lines, suppliers: r._count.invitees })), { meta: { total, page, pageSize } });
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  if (typeof body.linesText === 'string') body.lines = parseRfqLinesText(body.linesText);
  if (typeof body.supplierIdsText === 'string') body.supplierIds = parseIdList(body.supplierIdsText);
  delete body.linesText;
  delete body.supplierIdsText;
  const rfq = await createRfq(actor, body, clientIp(req));
  return ok(requestId, { id: rfq.id, code: rfq.code, status: rfq.status }, { status: 201 });
});
