import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { z } from 'zod';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { recordSupplierInvoice } from '@/modules/purchasing/payables';

export const dynamic = 'force-dynamic';

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = await readJson(req, z.any());
  const bill = await recordSupplierInvoice(actor, body, clientIp(req));
  return ok(requestId, { id: bill.id, supplierInvoiceNo: bill.supplierInvoiceNo, amountIqd: bill.amountIqd.toString() }, { status: 201 });
});
