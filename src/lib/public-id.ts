import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 26-character Crockford base32 public identifier (shown on documents and in the storefront). */
export function newPublicId(): string {
  let out = '';
  for (const b of randomBytes(26)) out += CROCKFORD[b % 32];
  return out;
}
