import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { bulkQuotationAction, BULK_ACTIONS } from '@/modules/sales/quotations';

export const dynamic = 'force-dynamic';

const bulkSchema = z.object({
  action: z.enum(BULK_ACTIONS),
  ids: z.array(z.string().uuid()).min(1).max(200),
  reason: z.string().trim().max(300).nullable().optional(),
});

/**
 * Bulk cancel (sent/accepted/draft, reason required), move-to-trash (drafts only) and restore (trashed).
 * Every item is checked and audited individually; ineligible items are returned in `skipped` with the reason.
 */
export const POST = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.QUOTATION_MANAGE);
  const body = await readJson(req, bulkSchema);
  const result = await bulkQuotationAction(actor, body);
  return ok(requestId, result);
});
