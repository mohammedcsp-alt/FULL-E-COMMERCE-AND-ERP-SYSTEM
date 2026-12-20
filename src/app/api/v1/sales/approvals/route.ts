import type { NextRequest } from 'next/server';
import type { ApprovalKind } from '@prisma/client';
import { apiRoute, ok } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { listPendingApprovals } from '@/modules/sales/approvals';

export const dynamic = 'force-dynamic';

const KINDS: ApprovalKind[] = ['CREDIT_NOTE_POST', 'PAYMENT_REVERSAL', 'FINANCIAL_ADJUSTMENT', 'COURIER_SETTLEMENT', 'DISCOUNT_OVERRIDE', 'INVOICE_VOID'];

/** Pending approval queue. Requires `approval.decide`: only checkers see the queue. */
export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.APPROVAL_DECIDE);
  const sp = req.nextUrl.searchParams;
  const kind = KINDS.includes(sp.get('kind') as ApprovalKind) ? (sp.get('kind') as ApprovalKind) : undefined;
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const result = await listPendingApprovals({ kind, page, pageSize: 25 });
  return ok(requestId, result);
});
