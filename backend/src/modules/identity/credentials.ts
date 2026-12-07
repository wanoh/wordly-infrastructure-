import { createHmac, randomBytes, randomInt } from 'node:crypto';

const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** 256-bit device credential for the `wp_device` cookie (General PRD §6.3). */
export function generateDeviceCredential(): string {
  return randomBytes(32).toString('base64url');
}

export function isWellFormedDeviceCredential(value: string): boolean {
  return CREDENTIAL_PATTERN.test(value);
}

/** Peppered hash (`DEVICE_CRED_PEPPER`); the raw credential is never stored. */
export function hashDeviceCredential(pepper: string, credential: string): Buffer {
  return createHmac('sha256', pepper).update(`wp-device:${credential}`).digest();
}

/** Lowercase, no look-alikes (no i, l, o, u). */
const HANDLE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const HANDLE_LENGTH = 10;

/**
 * Random public handle, e.g. `p7k2m9x4qa1` (~50 bits). Used in public profile URLs; it
 * reveals nothing about the wallet or player id. Players choose a nickname separately.
 */
export function generatePublicHandle(): string {
  let handle = 'p';
  for (let i = 0; i < HANDLE_LENGTH; i++)
    handle += HANDLE_ALPHABET.charAt(randomInt(HANDLE_ALPHABET.length));
  return handle;
}
