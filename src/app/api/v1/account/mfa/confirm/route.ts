import { z } from 'zod';
import { apiRoute, clientIp, ok, readJson } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { confirmEnrollment } from '@/modules/identity/mfa';

export const dynamic = 'force-dynamic';

const schema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Code must be 6 digits') });

export const POST = apiRoute(async (req, _ctx, requestId) => {
  const me = await getCurrentUser();
  if (!me) throw errors.unauthorized();
  const body = await readJson(req, schema);
  const { recoveryCodes } = await confirmEnrollment(me.id, body.code, clientIp(req), me.sessionId);
  return ok(requestId, { enabled: true, recoveryCodes });
});
