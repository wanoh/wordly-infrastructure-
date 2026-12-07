import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Opaque 256-bit session token (Backend PRD §5.1). Only its keyed hash is stored. */
export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** Cheap shape check so garbage cookies never reach the database. */
export function isWellFormedSessionToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

/**
 * HMAC-SHA256 keyed with SESSION_SECRET, so a database dump alone cannot be used to
 * forge or look up sessions. Rotating SESSION_SECRET therefore signs everyone out.
 */
export function hashSessionToken(secret: string, token: string): Buffer {
  return createHmac('sha256', secret).update(`wp-session:${token}`).digest();
}

/**
 * CSRF token bound to one session: valid only together with that session, so a cookie
 * planted by a sibling subdomain cannot be paired with a victim's session.
 */
export function csrfTokenFor(secret: string, sessionId: string): string {
  return createHmac('sha256', secret).update(`wp-csrf:${sessionId}`).digest('base64url');
}

/** Constant-time string comparison; empty strings never match. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}
