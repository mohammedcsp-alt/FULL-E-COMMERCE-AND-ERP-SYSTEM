// Authenticated encryption for secrets that must be read back (TOTP secrets): AES-256-GCM (S-4).
// Keys are versioned so they can be rotated: every ciphertext records the version of the key that sealed it.
// The associated data binds a ciphertext to its owner (e.g. the user id), so a ciphertext copied to another
// row does not decrypt.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const IV_BYTES = 12;
const TAG_BYTES = 16;

export class SecretBoxError extends Error {
  override name = "SecretBoxError";
}

/** Parses a base64 key that must decode to exactly 32 bytes. */
export function parseKey(base64: string, label: string): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== base64.replace(/=+$/, "")) {
    throw new SecretBoxError(`${label} must be 32 random bytes encoded as base64.`);
  }
  return key;
}

export class SecretBox {
  private readonly keys: ReadonlyMap<number, Buffer>;
  readonly currentVersion: number;

  constructor(keys: ReadonlyMap<number, Buffer>, currentVersion: number) {
    if (!keys.has(currentVersion)) {
      throw new SecretBoxError("The current key version has no key.");
    }
    for (const key of keys.values()) {
      if (key.length !== 32) {
        throw new SecretBoxError("Keys must be 32 bytes.");
      }
    }
    this.keys = keys;
    this.currentVersion = currentVersion;
  }

  seal(plaintext: Buffer, associatedData: string): { ciphertext: Buffer; keyVersion: number } {
    const key = this.keys.get(this.currentVersion) as Buffer;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(associatedData, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { ciphertext: Buffer.concat([iv, cipher.getAuthTag(), body]), keyVersion: this.currentVersion };
  }

  open(ciphertext: Buffer, keyVersion: number, associatedData: string): Buffer {
    const key = this.keys.get(keyVersion);
    if (!key) {
      throw new SecretBoxError("No key for this key version.");
    }
    if (ciphertext.length < IV_BYTES + TAG_BYTES) {
      throw new SecretBoxError("Ciphertext is too short.");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, ciphertext.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(associatedData, "utf8"));
    decipher.setAuthTag(ciphertext.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    try {
      return Buffer.concat([decipher.update(ciphertext.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
    } catch {
      throw new SecretBoxError("Decryption failed.");
    }
  }
}
