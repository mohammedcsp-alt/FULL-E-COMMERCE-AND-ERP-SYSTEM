import { apiRoute, ok } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { listPurchaseReturns } from '@/modules/purchasing/returns';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize') ?? 25) || 25));
  const { rows, total } = await listPurchaseReturns(actor, { page, pageSize });
  return ok(requestId, rows.map((r) => ({ id: r.id, code: r.code, status: r.status, supplier: r.supplier.nameEn, totalQty: r.totalQty, creditAmountIqd: r.creditAmountIqd.toFixed(4) })), { meta: { total, page, pageSize } });
});
