import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, totpCode, verifyTotp } from '@/lib/totp';
import { SecretBox } from '@/lib/secret-box';
import { randomBytes } from 'node:crypto';

describe('TOTP (RFC 4226 / RFC 6238)', () => {
  const secret = Buffer.from('12345678901234567890', 'ascii');

  it('matches the RFC 4226 HOTP test vectors', () => {
    expect(hotp(secret, 0)).toBe('755224');
    expect(hotp(secret, 1)).toBe('287082');
    expect(hotp(secret, 2)).toBe('359152');
  });

  it('accepts the current step and one step either side, rejects others', () => {
    const at = new Date(59_000);
    const code = totpCode(secret, at);
    expect(verifyTotp(secret, code, at).ok).toBe(true);
    expect(verifyTotp(secret, code, new Date(59_000 + 30_000)).ok).toBe(true);
    expect(verifyTotp(secret, code, new Date(59_000 + 120_000)).ok).toBe(false);
    expect(verifyTotp(secret, '000000', at).ok).toBe(false);
    expect(verifyTotp(secret, 'abcdef', at).ok).toBe(false);
  });

  it('never accepts a step at or before the last used step (no replay)', () => {
    const at = new Date(59_000);
    const first = verifyTotp(secret, totpCode(secret, at), at, { lastUsedStep: null });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(verifyTotp(secret, totpCode(secret, at), at, { lastUsedStep: first.step }).ok).toBe(false);
  });

  it('round-trips base32 secrets', () => {
    const raw = randomBytes(20);
    expect(base32Decode(base32Encode(raw)).equals(raw)).toBe(true);
  });
});

describe('secret box (AES-256-GCM)', () => {
  const key = randomBytes(32);
  const box = new SecretBox(new Map([[1, key]]), 1);

  it('opens its own ciphertext and rejects a different owner (associated data)', () => {
    const sealed = box.seal(Buffer.from('totp-secret'), 'user:a');
    expect(box.open(sealed.ciphertext, sealed.keyVersion, 'user:a').toString()).toBe('totp-secret');
    expect(() => box.open(sealed.ciphertext, sealed.keyVersion, 'user:b')).toThrow();
  });

  it('rejects tampered ciphertext', () => {
    const sealed = box.seal(Buffer.from('x'), 'user:a');
    const bad = Buffer.from(sealed.ciphertext);
    bad[bad.length - 1] ^= 0xff;
    expect(() => box.open(bad, sealed.keyVersion, 'user:a')).toThrow();
  });
});
