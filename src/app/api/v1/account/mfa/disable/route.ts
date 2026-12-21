import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { disableMfa } from '@/modules/identity/mfa';

export const dynamic = 'force-dynamic';

const schema = z.object({
  password: z.string().min(1).max(128),
  code: z.string().trim().regex(/^\d{6}$/, 'Code must be 6 digits'),
});

/** Disabling needs the current password and a valid code, so a stolen session alone cannot remove MFA. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const me = await getCurrentUser();
  if (!me) throw errors.unauthorized();
  const body = await readJson(req, schema);
  await disableMfa(me.id, body, clientIp(req));
  return ok(requestId, { enabled: false });
});
