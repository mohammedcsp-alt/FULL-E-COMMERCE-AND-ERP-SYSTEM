import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { regenerateRecoveryCodes } from '@/modules/identity/mfa';

export const dynamic = 'force-dynamic';

const schema = z.object({
  password: z.string().min(1).max(128),
  code: z.string().trim().regex(/^\d{6}$/, 'Code must be 6 digits'),
});

/** Replaces all unused recovery codes. The new codes are returned once. Needs password and a current code. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const me = await getCurrentUser();
  if (!me) throw errors.unauthorized();
  const body = await readJson(req, schema);
  const result = await regenerateRecoveryCodes(me.id, body, clientIp(req));
  return ok(requestId, result, { status: 201 });
});
