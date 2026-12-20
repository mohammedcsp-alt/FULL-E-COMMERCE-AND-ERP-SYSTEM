import { z } from 'zod';
import type { NextRequest } from 'next/server';
import { apiRoute, ok, readJson } from '@/lib/api';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { listPayments, recordPayment } from '@/modules/sales/payments';

export const dynamic = 'force-dynamic';

const schema = z.object({
  orderId: z.string().uuid(),
  method: z.enum(['CASH', 'BANK_TRANSFER']),
  amount: z.string().regex(/^\d{1,12}$/, 'Whole IQD amount'),
  bankReference: z.string().trim().max(80).optional(),
  note: z.string().trim().max(500).optional(),
  allocations: z.array(z.object({ invoiceId: z.string().uuid(), amount: z.string().regex(/^\d{1,12}$/, 'Whole IQD amount') })).max(20),
});

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.PAYMENT_RECORD);
  const body = await readJson(req, schema);
  const p = await recordPayment(actor, body);
  return ok(requestId, { id: p.id, paymentNumber: p.paymentNumber, status: p.status }, { status: 201 });
});

export const GET = apiRoute(async (req: NextRequest, _ctx, requestId) => {
  requirePermission(await getCurrentUser(), PERMISSIONS.PAYMENT_VIEW);
  const sp = req.nextUrl.searchParams;
  const allowed = ['RECORDED', 'REVERSAL_PENDING', 'REVERSED'];
  const status = allowed.includes(sp.get('status') ?? '') ? (sp.get('status') as 'RECORDED') : '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  return ok(requestId, await listPayments({ q: (sp.get('q') ?? '').trim().slice(0, 80), status, page, pageSize: 25 }));
});
