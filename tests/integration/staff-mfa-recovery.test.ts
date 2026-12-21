import { describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/passwords';
import { base32Decode, totpCode } from '@/lib/totp';
import { createSession, mfaPending } from '@/lib/session';
import { authenticate } from '@/modules/identity/auth-service';
import { assertMfaMayBeDisabled, beginEnrollment, confirmEnrollment, looksLikeRecoveryCode, normalizeRecoveryCode, regenerateRecoveryCodes, getMfaStatus } from '@/modules/identity/mfa';
import { freshIp, uniquePhone } from '../helpers/fixtures';

/** Staff MFA recovery codes and session MFA verification. Each case uses its own staff account and IP. */
const PASSWORD = 'Staff-Recovery-test-1';

async function enrolledStaff() {
  const staff = await db.user.create({
    data: { phone: uniquePhone(), passwordHash: await hashPassword(PASSWORD), userType: 'STAFF', status: 'ACTIVE', fullNameEn: 'Recovery test staff' },
  });
  const ip = freshIp();
  const setup = await beginEnrollment(staff.id, ip);
  const secret = base32Decode(setup.secret);
  const session = await createSession(staff.id, 'vitest');
  const sessionRow = await db.session.findFirstOrThrow({ where: { userId: staff.id }, orderBy: { createdAt: 'desc' } });
  const { recoveryCodes } = await confirmEnrollment(staff.id, totpCode(secret, new Date()), ip, sessionRow.id);
  return { staff, secret, recoveryCodes, sessionId: sessionRow.id, session };
}

describe('recovery code format', () => {
  it('normalises case, spaces and dashes, and distinguishes recovery codes from TOTP codes', () => {
    expect(normalizeRecoveryCode(' abcde-fghjk ')).toBe('ABCDEFGHJK');
    expect(looksLikeRecoveryCode('ABCDE-FGHJK')).toBe(true);
    expect(looksLikeRecoveryCode('123456')).toBe(false);
    expect(looksLikeRecoveryCode('ABCDE-FGH0K')).toBe(false); // 0 is not in the alphabet
  });
});

describe('policy and session enforcement rules', () => {
  it('pending only for staff when required, until enrolled and verified in this session', () => {
    const verified = new Date();
    expect(mfaPending({ userType: 'CUSTOMER', mfaEnabledAt: null }, null, true)).toBe(false);
    expect(mfaPending({ userType: 'STAFF', mfaEnabledAt: null }, null, false)).toBe(false);
    expect(mfaPending({ userType: 'STAFF', mfaEnabledAt: null }, null, true)).toBe(true);
    expect(mfaPending({ userType: 'STAFF', mfaEnabledAt: new Date() }, null, true)).toBe(true);
    expect(mfaPending({ userType: 'STAFF', mfaEnabledAt: new Date() }, verified, true)).toBe(false);
  });

  it('refuses to disable MFA while it is required', () => {
    expect(() => assertMfaMayBeDisabled(true)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => assertMfaMayBeDisabled(false)).not.toThrow();
  });
});

describe('staff recovery codes', () => {
  it('issues ten codes, marks the enrolling session verified, and accepts a code once', async () => {
    const { staff, recoveryCodes, sessionId } = await enrolledStaff();
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);

    const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(row.mfaVerifiedAt).not.toBeNull();
    expect((await getMfaStatus(staff.id)).recoveryCodesRemaining).toBe(10);

    const code = recoveryCodes[0];
    const user = await authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin', totpCode: code.toLowerCase() });
    expect(user).toMatchObject({ id: staff.id, mfaVerified: true });
    expect((await getMfaStatus(staff.id)).recoveryCodesRemaining).toBe(9);

    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin', totpCode: code })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('lets exactly one of two concurrent sign-ins use the same recovery code', async () => {
    const { staff, recoveryCodes } = await enrolledStaff();
    const code = recoveryCodes[1];
    const results = await Promise.allSettled([
      authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin', totpCode: code }),
      authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin', totpCode: code }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await getMfaStatus(staff.id)).recoveryCodesRemaining).toBe(9);
  });

  it('regeneration needs the password and invalidates every unused old code', async () => {
    const { staff, secret, recoveryCodes } = await enrolledStaff();
    const ip = freshIp();
    await expect(regenerateRecoveryCodes(staff.id, { password: 'wrong-password-1', code: '000000' }, ip)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    // Advance to the next TOTP step so the regeneration code is unused.
    const next = new Date(Date.now() + 30_000);
    const fresh = await regenerateRecoveryCodes(staff.id, { password: PASSWORD, code: totpCode(secret, next) }, ip).catch((e) => e);
    if (fresh instanceof Error) throw fresh;
    expect(fresh.recoveryCodes).toHaveLength(10);
    expect((await getMfaStatus(staff.id)).recoveryCodesRemaining).toBe(10);

    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin', totpCode: recoveryCodes[0] })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin', totpCode: fresh.recoveryCodes[0] })).resolves.toMatchObject({ mfaVerified: true });
  });
});
