import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { createPurchaseRequest, listPurchaseRequests } from '@/modules/purchasing/requests';
import { parsePrLinesText } from '@/modules/purchasing/line-text';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') ?? 25) || 25));
  const { rows, total } = await listPurchaseRequests(actor, { page, pageSize });
  return ok(requestId, rows.map((r) => ({ id: r.id, code: r.code, status: r.status, lines: r._count.lines })), { meta: { total, page, pageSize } });
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  if (typeof body.linesText === 'string') body.lines = parsePrLinesText(body.linesText);
  delete body.linesText;
  const pr = await createPurchaseRequest(actor, body, clientIp(req));
  return ok(requestId, { id: pr.id, code: pr.code, status: pr.status }, { status: 201 });
});
