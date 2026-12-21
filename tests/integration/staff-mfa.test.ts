import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/passwords';
import { base32Decode, totpCode } from '@/lib/totp';
import { authenticate } from '@/modules/identity/auth-service';
import { beginEnrollment, confirmEnrollment, disableMfa, getMfaStatus } from '@/modules/identity/mfa';
import { freshIp, uniquePhone } from '../helpers/fixtures';

/**
 * Staff TOTP (MFA). Time is faked (Date only) so the test can step across 30-second windows deterministically.
 * Rate-limit buckets persist in the test DB, so every case uses a new staff account and IP.
 */
const PASSWORD = 'Staff-MFA-test-1';
const T0 = new Date(Date.UTC(2026, 11, 21, 10, 0, 10)); // 10s into a step
const STEP_MS = 30_000;

async function newStaff() {
  return db.user.create({
    data: { phone: uniquePhone(), passwordHash: await hashPassword(PASSWORD), userType: 'STAFF', status: 'ACTIVE', fullNameEn: 'MFA test staff' },
  });
}

function at(ms: number) {
  vi.setSystemTime(new Date(T0.getTime() + ms));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('staff MFA: enrollment, sign-in, replay and disable', () => {
  it('activates only after a valid code, then requires a fresh code at each sign-in', async () => {
    const staff = await newStaff();
    const ip = freshIp();

    const setup = await beginEnrollment(staff.id, ip);
    const secret = base32Decode(setup.secret);

    // A wrong code does not activate enrollment.
    await expect(confirmEnrollment(staff.id, '000000', ip)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await getMfaStatus(staff.id)).enabled).toBe(false);

    // The current code activates it. That step is now used.
    await confirmEnrollment(staff.id, totpCode(secret, new Date()), ip);
    expect((await getMfaStatus(staff.id)).enabled).toBe(true);

    // Password alone is no longer enough for staff sign-in.
    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip, portal: 'admin' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    // The next time step's code works once...
    at(STEP_MS);
    const code = totpCode(secret, new Date());
    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip, portal: 'admin', totpCode: code })).resolves.toMatchObject({ id: staff.id });
    // ...and the same code is rejected on replay.
    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip, portal: 'admin', totpCode: code })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    const failures = await db.auditLog.count({ where: { entityId: staff.id, action: 'auth.mfa_failed' } });
    // Only the replayed code is a failed verification. A sign-in without any code is refused before a code is checked.
    expect(failures).toBe(1);
  });

  it('refuses to start a second enrollment while active, and disable needs password and a current code', async () => {
    const staff = await newStaff();
    const ip = freshIp();
    const setup = await beginEnrollment(staff.id, ip);
    const secret = base32Decode(setup.secret);
    await confirmEnrollment(staff.id, totpCode(secret, new Date()), ip);

    await expect(beginEnrollment(staff.id, ip)).rejects.toMatchObject({ code: 'CONFLICT' });

    at(STEP_MS);
    await expect(disableMfa(staff.id, { password: 'wrong-password-1', code: totpCode(secret, new Date()) }, ip)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await disableMfa(staff.id, { password: PASSWORD, code: totpCode(secret, new Date()) }, ip);
    expect((await getMfaStatus(staff.id)).enabled).toBe(false);
    // Once disabled, password sign-in works again without a code.
    await expect(authenticate({ phone: staff.phone, password: PASSWORD, ip: freshIp(), portal: 'admin' })).resolves.toMatchObject({ id: staff.id });
  });

  it('is not available to customers', async () => {
    const customer = await db.user.create({
      data: { phone: uniquePhone(), passwordHash: await hashPassword(PASSWORD), userType: 'CUSTOMER', status: 'ACTIVE' },
    });
    await expect(beginEnrollment(customer.id, freshIp())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
