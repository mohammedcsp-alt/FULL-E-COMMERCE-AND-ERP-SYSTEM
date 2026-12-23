import { z } from 'zod';
import { apiRoute, ok } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser, requirePermission } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { previewSalesOrderImport } from '@/modules/sales/sales-order-import';

export const dynamic = 'force-dynamic';

const fieldsSchema = z.object({
  customerId: z.string().uuid(),
  existingSkuIds: z.array(z.string().uuid()).max(200).default([]),
});

/** Read-only preview of a sales-order line file. Requires order edit rights (same gate as creating a draft). */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = requirePermission(await getCurrentUser(), PERMISSIONS.ORDER_EDIT_ADMIN);
  const form = await req.formData().catch(() => {
    throw errors.validation('Send the file as multipart form data');
  });
  const file = form.get('file');
  if (!(file instanceof File)) throw errors.validation('Choose a CSV or Excel file');
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.csv') && !lower.endsWith('.xlsx')) throw errors.validation('Only .csv and .xlsx files are accepted');
  let existing: unknown = [];
  const raw = form.get('existingSkuIds');
  if (typeof raw === 'string' && raw.trim()) {
    try {
      existing = JSON.parse(raw);
    } catch {
      throw errors.validation('existingSkuIds must be a JSON array');
    }
  }
  const fields = fieldsSchema.parse({ customerId: form.get('customerId'), existingSkuIds: existing });
  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await previewSalesOrderImport(actor, { customerId: fields.customerId, buffer, filename: file.name, existingSkuIds: fields.existingSkuIds });
  return ok(requestId, result);
});

