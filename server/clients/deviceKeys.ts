import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/** How long a device that gave a key has to prove it before it is listed by its name; it proves right after ready. */
export const PROOF_WAIT_MS = 10_000;

/** A challenge for one connection: 32 random bytes, base64. */
export function newChallenge(): string {
  return randomBytes(32).toString('base64');
}

/** The device's public key when it is an EC P-256 key as SPKI DER, base64; null for anything else. */
export function publicKeyOf(text: unknown): KeyObject | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > 512) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

/** Which device a key is: 'key:' and the first 16 hex of its SPKI bytes' SHA-256, short enough to read, long enough never to collide here. */
export function keyId(key: KeyObject): string {
  const spki = key.export({ format: 'der', type: 'spki' });
  return `key:${createHash('sha256').update(spki).digest('hex').slice(0, 16)}`;
}

/** A device known only by what it says it is called. */
export function nameId(name: string): string {
  return `name:${name}`;
}

/** Whether the signature is the key's over the challenge's bytes: ECDSA with SHA-256, DER, as Android Keystore signs. */
export function signedBy(key: KeyObject, challenge: string, signature: unknown): boolean {
  if (typeof signature !== 'string' || signature.length === 0) return false;
  try {
    return verify('sha256', Buffer.from(challenge, 'base64'), { key, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
