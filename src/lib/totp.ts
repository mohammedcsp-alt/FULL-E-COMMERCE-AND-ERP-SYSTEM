// Time-based one-time passwords (RFC 6238, built on HOTP RFC 4226) with Node's built-in HMAC (S-2).
// Policy (AR-1 P-5): SHA-1, 6 digits, 30-second steps, ±1 step of clock tolerance, no reuse of a step.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) {
      throw new Error("Invalid base32 character.");
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** A new random 160-bit secret (the RFC 4226 recommended length for SHA-1). */
export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

/** HOTP value for a counter (RFC 4226 §5.3, dynamic truncation). */
export function hotp(secret: Buffer, counter: number, digits: number = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(message).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The time step containing `at`. */
export function totpStep(at: Date, period: number = TOTP_PERIOD_SECONDS): number {
  return Math.floor(at.getTime() / 1000 / period);
}

export function totpCode(secret: Buffer, at: Date, digits: number = TOTP_DIGITS): string {
  return hotp(secret, totpStep(at), digits);
}

export type TotpCheck = { readonly ok: true; readonly step: number } | { readonly ok: false };

/**
 * Checks a code against the current step and one step either side. A step at or before `lastUsedStep` is
 * rejected, so a code can never be used twice.
 */
export function verifyTotp(
  secret: Buffer,
  code: string,
  at: Date,
  options: { lastUsedStep?: number | null; window?: number } = {},
): TotpCheck {
  if (!/^\d{6}$/.test(code)) {
    return { ok: false };
  }
  const window = options.window ?? 1;
  const current = totpStep(at);
  const given = Buffer.from(code);
  let matched: number | undefined;
  // Check every candidate without stopping early, so timing does not reveal which step matched.
  for (let delta = -window; delta <= window; delta += 1) {
    const step = current + delta;
    const expected = Buffer.from(hotp(secret, step));
    if (timingSafeEqual(expected, given) && matched === undefined) {
      matched = step;
    }
  }
  if (matched === undefined) {
    return { ok: false };
  }
  if (
    options.lastUsedStep !== null &&
    options.lastUsedStep !== undefined &&
    matched <= options.lastUsedStep
  ) {
    return { ok: false };
  }
  return { ok: true, step: matched };
}

/** otpauth:// URI for authenticator apps (shown as a QR code and as a manual key). */
export function otpauthUri(params: { issuer: string; account: string; secret: Buffer }): string {
  const label = encodeURIComponent(`${params.issuer}:${params.account}`);
  const query = new URLSearchParams({
    secret: base32Encode(params.secret),
    issuer: params.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}
