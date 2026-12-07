import {
  CSRF_COOKIE,
  CSRF_HEADER,
  DEVICE_COOKIE,
  SESSION_COOKIE,
  type SessionChannel,
} from '@wordplay/schemas';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { AuthSession, SessionAuthenticator } from '../modules/identity/session.service.ts';
import { safeEqual } from '../modules/identity/session-tokens.ts';
import { AppError } from './errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const isUnsafe = (req: Request) => !SAFE_METHODS.has(req.method);

export interface CookieSettings {
  /** `COOKIE_DOMAIN`; `localhost` means host-only cookies (browsers reject Domain=localhost). */
  domain: string;
}

function baseCookie({ domain }: CookieSettings): CookieOptions {
  return {
    secure: true,
    sameSite: 'lax',
    path: '/',
    ...(domain !== 'localhost' && { domain }),
  };
}

/** Sets `wp_session` (httpOnly) and `wp_csrf` (readable) with the session's expiry. */
export function setSessionCookies(
  res: Response,
  settings: CookieSettings,
  values: { token: string; csrfToken: string; expiresAt: Date },
): void {
  const base = { ...baseCookie(settings), expires: values.expiresAt };
  res.cookie(SESSION_COOKIE, values.token, { ...base, httpOnly: true });
  res.cookie(CSRF_COOKIE, values.csrfToken, { ...base, httpOnly: false });
}

/** `wp_device`: httpOnly, long-lived device credential (Backend PRD §5.1). */
export function setDeviceCookie(
  res: Response,
  settings: CookieSettings,
  credential: string,
  maxAgeDays: number,
): void {
  res.cookie(DEVICE_COOKIE, credential, {
    ...baseCookie(settings),
    httpOnly: true,
    maxAge: maxAgeDays * 24 * 60 * 60 * 1000,
  });
}

export function readDeviceCookie(req: Request): string | undefined {
  return readCookie(req, DEVICE_COOKIE);
}

export function clearSessionCookies(res: Response, settings: CookieSettings): void {
  const base = baseCookie(settings);
  res.clearCookie(SESSION_COOKIE, { ...base, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...base, httpOnly: false });
}

function readCookie(req: Request, name: string): string | undefined {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * State-changing requests must come from an allowed frontend origin (Backend PRD §5.1
 * "plus Origin check"). Applies with or without a session, which also blocks login CSRF.
 * Requests without an Origin header are refused: browsers always send it on these methods.
 */
export function originCheck(allowedOrigins: readonly string[]): RequestHandler {
  return (req, _res, next) => {
    if (!isUnsafe(req)) {
      next();
      return;
    }
    const origin = req.get('origin');
    if (origin === undefined || !allowedOrigins.includes(origin)) {
      next(new AppError('FORBIDDEN', 'Origin not allowed'));
      return;
    }
    next();
  };
}

/**
 * Resolves the `wp_session` cookie into `req.auth`. Never rejects by itself; routes opt in
 * with `requireAuth`. Re-sends cookies when the expiry slid; clears them when the cookie is
 * dead so clients stop sending it.
 */
export function loadSession(
  sessions: SessionAuthenticator,
  settings: CookieSettings,
): RequestHandler {
  return async (req, res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token === undefined) {
      next();
      return;
    }
    const session = await sessions.authenticate(token);
    if (session === null) {
      clearSessionCookies(res, settings);
      next();
      return;
    }
    req.auth = session;
    if (session.refreshed) {
      setSessionCookies(res, settings, {
        token,
        csrfToken: sessions.csrfTokenFor(session.sessionId),
        expiresAt: session.expiresAt,
      });
    }
    next();
  };
}

const PLAYER_CHANNELS: readonly SessionChannel[] = ['minipay', 'web'];

/**
 * Requires a live session on one of `channels` (players by default; admin routes pass
 * `['admin']`). On state-changing methods also requires the CSRF double submit: the
 * `X-CSRF-Token` header must equal the `wp_csrf` cookie and the token bound to this session.
 */
export function requireAuth(
  sessions: SessionAuthenticator,
  options: { channels?: readonly SessionChannel[] } = {},
): RequestHandler {
  const channels = options.channels ?? PLAYER_CHANNELS;
  return (req, _res, next) => {
    const session = req.auth;
    if (session === undefined || !channels.includes(session.channel)) {
      next(new AppError('UNAUTHENTICATED', 'Sign in required'));
      return;
    }
    if (isUnsafe(req)) {
      const header = req.get(CSRF_HEADER) ?? '';
      const cookie = readCookie(req, CSRF_COOKIE) ?? '';
      const expected = sessions.csrfTokenFor(session.sessionId);
      if (!safeEqual(header, cookie) || !safeEqual(header, expected)) {
        next(new AppError('FORBIDDEN', 'CSRF token missing or invalid'));
        return;
      }
    }
    next();
  };
}

/** For handlers behind `requireAuth`. */
export function authOf(req: Request): AuthSession {
  if (req.auth === undefined) throw new Error('authOf() used on a route without requireAuth');
  return req.auth;
}
