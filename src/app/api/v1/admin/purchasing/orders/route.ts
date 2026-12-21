import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { z } from 'zod';
import { createPurchaseOrder, listPurchaseOrders, parsePoLinesText } from '@/modules/purchasing/orders';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') ?? 25) || 25));
  const status = (sp.get('status') ?? undefined) as Parameters<typeof listPurchaseOrders>[1]['status'];
  const { rows, total } = await listPurchaseOrders(actor, { status, page, pageSize });
  return ok(requestId, rows.map((r) => ({ id: r.id, poNumber: r.poNumber, status: r.status, supplier: r.supplier.nameEn, currency: r.currency, lines: r._count.lines })), { meta: { total, page, pageSize } });
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  // The admin form sends linesText (SKU,QTY,COST per line); the API also accepts a lines array.
  if (typeof body.linesText === 'string') body.lines = parsePoLinesText(body.linesText);
  delete body.linesText;
  const po = await createPurchaseOrder(actor, body, clientIp(req));
  return ok(requestId, { id: po.id, poNumber: po.poNumber, status: po.status }, { status: 201 });
});
