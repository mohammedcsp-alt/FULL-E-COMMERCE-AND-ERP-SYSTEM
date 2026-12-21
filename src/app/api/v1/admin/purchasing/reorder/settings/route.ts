import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { reorderSettingsSchema, setReorderSettings } from '@/modules/purchasing/reorder';

export const dynamic = 'force-dynamic';

const schema = z.object({ skuCode: z.string().trim().min(1).max(64) }).and(z.record(z.string(), z.any()));

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const actor = await getCurrentUser();
  if (!actor) throw errors.unauthorized();
  const body = await readJson(req, schema);
  const { skuCode, ...settings } = body;
  const updated = await setReorderSettings(actor, skuCode, reorderSettingsSchema.parse(settings), clientIp(req));
  return ok(requestId, { sku: updated.sku, reorderLevel: updated.reorderLevel, reorderQty: updated.reorderQty });
});
