import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { listStockCounts, MAX_COUNT_SKUS, openStockCount } from '@/modules/inventory/counts';

export const dynamic = 'force-dynamic';

const openSchema = z.object({
  // Accepts a JSON array or pasted text separated by commas, spaces or new lines.
  skuCodes: z.preprocess(
    (v) => (typeof v === 'string' ? v.split(/[\s,]+/).filter(Boolean) : v),
    z.array(z.string().trim().min(1).max(64)).min(1).max(MAX_COUNT_SKUS),
  ),
  note: z.string().trim().max(500).nullable().optional(),
});

export const GET = apiRoute(async (req, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.INVENTORY_VIEW);
  const sp = req.nextUrl.searchParams;
  const status = sp.get('status') === 'OPEN' || sp.get('status') === 'CLOSED' ? (sp.get('status') as 'OPEN' | 'CLOSED') : undefined;
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') ?? 25) || 25));
  const { rows, total } = await listStockCounts({ status, page, pageSize });
  return ok(requestId, rows.map((r) => ({ id: r.id, code: r.code, status: r.status, openedAt: r.openedAt, closedAt: r.closedAt, lines: r._count.lines })), { meta: { total, page, pageSize } });
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.INVENTORY_COUNT_MANAGE);
  const body = await readJson(req, openSchema);
  const count = await openStockCount(actor, body, clientIp(req));
  return ok(requestId, { id: count.id, code: count.code, status: count.status }, { status: 201 });
});
