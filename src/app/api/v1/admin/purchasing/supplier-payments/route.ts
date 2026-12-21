import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { z } from 'zod';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { requestSupplierPayment } from '@/modules/purchasing/payables';

export const dynamic = 'force-dynamic';

/** Creates a maker-checker request. The payment is posted only when a different purchase.approve holder approves it. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = (await readJson(req, z.record(z.string(), z.any()))) as Record<string, unknown>;
  // allocText: one "BILL_ID,AMOUNT_IQD" per line (the form); the API also accepts an allocations array.
  if (typeof body.allocText === 'string') {
    body.allocations = body.allocText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const [invoiceId, amountIqd] = l.split(/[,\t ]+/);
      if (!invoiceId || !amountIqd) throw errors.validation('Each allocation line needs BILL_ID,AMOUNT_IQD');
      return { invoiceId, amountIqd };
    });
  }
  delete body.allocText;
  const request = await requestSupplierPayment(actor, body, clientIp(req));
  return ok(requestId, { requestId: request.id, status: request.status }, { status: 202 });
});
