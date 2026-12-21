import 'server-only';
import { createHmac, hkdfSync, randomInt } from 'node:crypto';
import { db } from '@/lib/db';
import { errors } from '@/lib/errors';
import { config } from '@/lib/config';
import { writeAudit } from '@/lib/audit';
import { verifyPassword } from '@/lib/passwords';
import { SecretBox } from '@/lib/secret-box';
import { base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from '@/lib/totp';

/**
 * Staff TOTP (RFC 6238) with single-use recovery codes.
 * Enrollment stores a pending sealed secret; it becomes active only after a valid code. Enrollment then issues
 * recovery codes (shown once; only keyed hashes are stored). Once active, staff sign-in requires a current code or
 * an unused recovery code. Customers do not use TOTP; they use phone OTP.
 * In production MFA is mandatory for staff (config.staffMfaRequired): it cannot be disabled and sessions without a
 * verified MFA sign-in get no permissions (see session.ts).
 */

export const MFA_KEY_VERSION = 1;
const ISSUER = 'SupplyNest Unified ERP';
const RECOVERY_COUNT = 10;
/** Unambiguous alphabet (no 0/O/1/I). Ten characters ≈ 49 bits per code. */
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

function recoveryHash(normalized: string): string {
  const key = Buffer.from(hkdfSync('sha256', config.APP_SECRET, Buffer.alloc(0), 'supplynest-staff-recovery-v1', 32));
  return createHmac('sha256', key).update(normalized).digest('hex');
}

/** Upper-cases and strips spaces and dashes so `abcde-fghjk` and `ABCDEFGHJK` match. */
export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, '');
}

/** A recovery code is ten characters from the recovery alphabet. A TOTP code is six digits, so the two never collide. */
export function looksLikeRecoveryCode(raw: string): boolean {
  const n = normalizeRecoveryCode(raw);
  return n.length === 10 && [...n].every((c) => RECOVERY_ALPHABET.includes(c));
}

function generateRecoveryCodes(): string[] {
  const out: string[] = [];
  while (out.length < RECOVERY_COUNT) {
    let raw = '';
    for (let i = 0; i < 10; i++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    if (!out.includes(code)) out.push(code);
  }
  return out;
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
  const recoveryCodesRemaining = user.mfaEnabledAt ? await db.staffRecoveryCode.count({ where: { userId, usedAt: null } }) : 0;
  return {
    enabled: user.mfaEnabledAt !== null,
    enabledAt: user.mfaEnabledAt,
    required: config.staffMfaRequired,
    recoveryCodesRemaining,
    pendingSetup,
  };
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

/**
 * Activates a pending secret after one valid code. The code's step is recorded so it cannot be replayed.
 * Issues recovery codes (returned once, never retrievable again) and marks the enrolling session as MFA-verified,
 * because the code just entered proves possession of the authenticator.
 */
export async function confirmEnrollment(userId: string, code: string, ip: string | null, sessionId?: string): Promise<{ recoveryCodes: string[] }> {
  const user = await staffUser(userId);
  if (user.mfaEnabledAt) throw errors.conflict('Authenticator is already enabled');
  const secret = openSecret(user);
  const now = new Date();
  const check = verifyTotp(secret, code, now, { lastUsedStep: null });
  if (!check.ok) throw errors.unauthorized('Incorrect authenticator code');
  const recoveryCodes = generateRecoveryCodes();
  await db.$transaction(async (tx) => {
    const claimed = await tx.user.updateMany({
      where: { id: user.id, mfaEnabledAt: null },
      data: { mfaEnabledAt: now, mfaLastStep: check.step },
    });
    if (claimed.count !== 1) throw errors.conflict('Authenticator is already enabled');
    await replaceRecoveryCodes(tx, user.id, recoveryCodes);
    if (sessionId) await tx.session.updateMany({ where: { id: sessionId, userId: user.id, revokedAt: null }, data: { mfaVerifiedAt: now } });
    await writeAudit(tx, { actorId: user.id, action: 'auth.mfa_enabled', entityType: 'user', entityId: user.id, ip });
  });
  return { recoveryCodes };
}

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

async function replaceRecoveryCodes(tx: Tx, userId: string, codes: string[]) {
  await tx.staffRecoveryCode.deleteMany({ where: { userId } });
  await tx.staffRecoveryCode.createMany({
    data: codes.map((c) => ({ userId, codeHash: recoveryHash(normalizeRecoveryCode(c)) })),
  });
}

/**
 * Disabling needs the password and a current code, so a stolen session alone cannot turn MFA off.
 * Refused entirely while the policy requires MFA (production).
 */
export async function disableMfa(userId: string, input: { password: string; code: string }, ip: string | null) {
  assertMfaMayBeDisabled(config.staffMfaRequired);
  const user = await staffUser(userId);
  if (!user.mfaEnabledAt) throw errors.conflict('Authenticator is not enabled');
  if (!(await verifyPassword(input.password, user.passwordHash))) throw errors.unauthorized('Incorrect password');
  await consumeStep(user, input.code, 'auth.mfa_disable_failed', ip);
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { mfaSecretCiphertext: null, mfaKeyVersion: null, mfaEnabledAt: null, mfaLastStep: null },
    });
    await tx.staffRecoveryCode.deleteMany({ where: { userId: user.id } });
    await writeAudit(tx, { actorId: user.id, action: 'auth.mfa_disabled', entityType: 'user', entityId: user.id, ip });
  });
}

export function assertMfaMayBeDisabled(required: boolean): void {
  if (required) throw errors.conflict('Two-step verification is mandatory for staff accounts and cannot be turned off');
}

/** Issues a fresh set of recovery codes, invalidating every unused code. Needs the password and a current code. */
export async function regenerateRecoveryCodes(userId: string, input: { password: string; code: string }, ip: string | null): Promise<{ recoveryCodes: string[] }> {
  const user = await staffUser(userId);
  if (!user.mfaEnabledAt) throw errors.conflict('Authenticator is not enabled');
  if (!(await verifyPassword(input.password, user.passwordHash))) throw errors.unauthorized('Incorrect password');
  await consumeStep(user, input.code, 'auth.mfa_recovery_regen_failed', ip);
  const recoveryCodes = generateRecoveryCodes();
  await db.$transaction(async (tx) => {
    await replaceRecoveryCodes(tx, user.id, recoveryCodes);
    await writeAudit(tx, { actorId: user.id, action: 'auth.mfa_recovery_codes_regenerated', entityType: 'user', entityId: user.id, ip });
  });
  return { recoveryCodes };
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

/** Consumes one unused recovery code. The conditional update makes each code single-use under concurrency. */
async function consumeRecoveryCode(userId: string, raw: string, ip: string | null): Promise<void> {
  const claimed = await db.staffRecoveryCode.updateMany({
    where: { userId, codeHash: recoveryHash(normalizeRecoveryCode(raw)), usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count !== 1) {
    await writeAudit(db, { actorId: userId, action: 'auth.mfa_failed', entityType: 'user', entityId: userId, ip, after: { method: 'recovery' } });
    throw errors.unauthorized('Incorrect or already used recovery code');
  }
  await writeAudit(db, { actorId: userId, action: 'auth.mfa_recovery_used', entityType: 'user', entityId: userId, ip });
}

/**
 * Called by sign-in for staff with an active authenticator. Accepts a current TOTP code or an unused recovery code.
 * Returns whether MFA was verified, so the new session can record it.
 */
export async function requireSignInCode(
  user: { id: string; mfaEnabledAt: Date | null; mfaSecretCiphertext: Uint8Array | null; mfaKeyVersion: number | null; mfaLastStep: number | null },
  code: string | undefined,
  ip: string | null,
): Promise<{ mfaVerified: boolean }> {
  if (!user.mfaEnabledAt) return { mfaVerified: false };
  if (!code) throw errors.unauthorized('Enter the 6-digit code from your authenticator app or a recovery code');
  if (looksLikeRecoveryCode(code)) {
    await consumeRecoveryCode(user.id, code, ip);
  } else {
    await consumeStep(user, code, 'auth.mfa_failed', ip);
  }
  return { mfaVerified: true };
}
