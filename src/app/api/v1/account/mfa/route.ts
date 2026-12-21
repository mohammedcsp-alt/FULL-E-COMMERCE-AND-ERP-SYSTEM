import { apiRoute, clientIp, ok } from '@/lib/api';
import { errors } from '@/lib/errors';
import { getCurrentUser } from '@/lib/session';
import { beginEnrollment, getMfaStatus } from '@/modules/identity/mfa';

export const dynamic = 'force-dynamic';

async function signedInStaffId(): Promise<string> {
  const me = await getCurrentUser();
  if (!me) throw errors.unauthorized();
  return me.id;
}

/** Staff authenticator status. Shows the pending setup key only to the account owner. */
export const GET = apiRoute(async (_req, _ctx, requestId) => {
  const status = await getMfaStatus(await signedInStaffId());
  return ok(requestId, status);
});

/** Starts enrollment: stores a pending sealed secret. It becomes active only after /confirm. */
export const POST = apiRoute(async (req, _ctx, requestId) => {
  const setup = await beginEnrollment(await signedInStaffId(), clientIp(req));
  return ok(requestId, setup);
});
