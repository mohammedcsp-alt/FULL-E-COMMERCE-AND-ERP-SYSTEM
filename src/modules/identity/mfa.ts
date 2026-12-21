import 'server-only';
import { hkdfSync } from 'node:crypto';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { config } from '@/lib/config';
import { writeAudit } from '@/lib/audit';
import { verifyPassword } from '@/lib/passwords';
import { SecretBox } from '@/lib/secret-box';
import { base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from '@/lib/totp';

/**
 * Staff TOTP (RFC 6238). Enrollment stores a pending sealed secret; it becomes active only after a valid code.
 * Once active, staff sign-in requires a current code, and each time step can be used once (mfaLastStep).
 * Customers do not use TOTP; they use phone OTP.
 */

export const MFA_KEY_VERSION = 1;
const ISSUER = 'SupplyNest Unified ERP';

let cachedBox: SecretBox | null = null;
/** Key derived from APP_SECRET with HKDF, so no separate secret is needed. Rotating APP_SECRET requires re-enrollment. */
function mfaBox(): SecretBox {
  if (!cachedBox) {
    const key = Buffer.from(hkdfSync('sha256', config.APP_SECRET, Buffer.alloc(0), 'supplynest-staff-mfa-v1', 32));
    cachedBox = new SecretBox(new Map([[MFA_KEY_VERSION, key]]), MFA_KEY_VERSION);
  }
  return cachedBox;
}

const aad = (userId: string) => `user:${userId}`;

function openSecret(row: { id: string; mfaSecretCiphertext: Uint8Array | null; mfaKeyVersion: number | null }): Buffer {
  if (!row.mfaSecretCiphertext || row.mfaKeyVersion === null) throw errors.validation('Authenticator setup has not started');
  return mfaBox().open(Buffer.from(row.mfaSecretCiphertext), row.mfaKeyVersion, aad(row.id));
}

async function staffUser(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || user.userType !== 'STAFF' || user.status !== 'ACTIVE') throw errors.forbidden('Authenticator codes are only for active staff accounts');
  return user;
}

export async function getMfaStatus(userId: string) {
  const user = await staffUser(userId);
  const pending = user.mfaEnabledAt === null && user.mfaSecretCiphertext !== null;
  let pendingSetup: { secret: string; otpauthUri: string } | null = null;
  if (pending) {
    const secret = openSecret(user);
    pendingSetup = {
      secret: base32Encode(secret),
      otpauthUri: otpauthUri({ issuer: ISSUER, account: user.phone, secret }),
    };
  }
  return { enabled: user.mfaEnabledAt !== null, enabledAt: user.mfaEnabledAt, pendingSetup };
}

/** Starts (or restarts) enrollment. Refused while MFA is already active; disable first to re-enroll. */
export async function beginEnrollment(userId: string, ip: string | null) {
  const user = await staffUser(userId);
  if (user.mfaEnabledAt) throw errors.conflict('Authenticator is already enabled. Disable it before enrolling again.');
  const secret = generateTotpSecret();
  const sealed = mfaBox().seal(secret, aad(user.id));
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { mfaSecretCiphertext: new Uint8Array(sealed.ciphertext), mfaKeyVersion: sealed.keyVersion, mfaLastStep: null },
    });
    await writeAudit(tx, { actorId: user.id, action: 'auth.mfa_enrollment_started', entityType: 'user', entityId: user.id, ip });
  });
  return { secret: base32Encode(secret), otpauthUri: otpauthUri({ issuer: ISSUER, account: user.phone, secret }) };
}

/** Activates a pending secret after one valid code. The code's step is recorded so it cannot be replayed. */
export async function confirmEnrollment(userId: string, code: string, ip: string | null) {
  const user = await staffUser(userId);
  if (user.mfaEnabledAt) throw errors.conflict('Authenticator is already enabled');
  const secret = openSecret(user);
  const now = new Date();
  const check = verifyTotp(secret, code, now, { lastUsedStep: null });
  if (!check.ok) throw errors.unauthorized('Incorrect authenticator code');
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { mfaEnabledAt: now, mfaLastStep: check.step } });
    await writeAudit(tx, { actorId: user.id, action: 'auth.mfa_enabled', entityType: 'user', entityId: user.id, ip });
  });
}

/** Disabling needs the password and a current code, so a stolen session alone cannot turn MFA off. */
export async function disableMfa(userId: string, input: { password: string; code: string }, ip: string | null) {
  const user = await staffUser(userId);
  if (!user.mfaEnabledAt) throw errors.conflict('Authenticator is not enabled');
  if (!(await verifyPassword(input.password, user.passwordHash))) throw errors.unauthorized('Incorrect password');
  await consumeStep(user, input.code, 'auth.mfa_disable_failed', ip);
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { mfaSecretCiphertext: null, mfaKeyVersion: null, mfaEnabledAt: null, mfaLastStep: null },
    });
    await writeAudit(tx, { actorId: user.id, action: 'auth.mfa_disabled', entityType: 'user', entityId: user.id, ip });
  });
}

/**
 * Verifies a code for an active authenticator and consumes its step atomically. The conditional update means two
 * concurrent sign-ins with the same code cannot both succeed.
 */
export async function consumeStep(
  user: { id: string; mfaSecretCiphertext: Uint8Array | null; mfaKeyVersion: number | null; mfaLastStep: number | null },
  code: string,
  failAction: string,
  ip: string | null,
): Promise<void> {
  const secret = openSecret(user);
  const check = verifyTotp(secret, code, new Date(), { lastUsedStep: user.mfaLastStep });
  if (!check.ok) {
    await writeAudit(db, { actorId: user.id, action: failAction, entityType: 'user', entityId: user.id, ip });
    throw errors.unauthorized('Incorrect authenticator code');
  }
  const claimed = await db.user.updateMany({
    where: { id: user.id, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: check.step } }] },
    data: { mfaLastStep: check.step },
  });
  if (claimed.count !== 1) throw errors.unauthorized('Incorrect authenticator code');
}

/** Called by sign-in for staff with active MFA. Throws unless the code is valid and unused. */
export async function requireSignInCode(
  user: { id: string; mfaEnabledAt: Date | null; mfaSecretCiphertext: Uint8Array | null; mfaKeyVersion: number | null; mfaLastStep: number | null },
  code: string | undefined,
  ip: string | null,
): Promise<void> {
  if (!user.mfaEnabledAt) return;
  if (!code) throw errors.unauthorized('Enter the 6-digit code from your authenticator app');
  await consumeStep(user, code, 'auth.mfa_failed', ip);
}
