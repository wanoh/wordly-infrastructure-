import type { IncomingHttpHeaders } from 'node:http';

/**
 * Device QA only (miniPayApp/QA.md): the preview server can forward API paths to a local
 * backend, so the app and the API share one HTTPS tunnel origin. Session cookies are
 * `SameSite=Lax`, so the app and the API must be on the same site, as they will be in
 * production.
 */
/** REST, health checks and Socket.IO (its WebSocket upgrade included, M4-5). */
const API_PREFIXES = ['/v1/', '/health/', '/socket.io/'] as const;

export function isApiPath(pathname: string): boolean {
  return API_PREFIXES.some((p) => pathname.startsWith(p));
}

/** Hop-by-hop headers are not forwarded (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
]);

/**
 * Headers for the upstream request: the client's own (cookies, Origin, CSRF) minus
 * hop-by-hop ones, plus one `X-Forwarded-For` hop (the backend's `TRUST_PROXY` counts it).
 * The tunnel's Host is passed on as `X-Forwarded-Host`.
 */
export function upstreamHeaders(
  incoming: IncomingHttpHeaders,
  remoteAddress: string | undefined,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.has(name) || name === 'host') continue;
    out[name] = value;
  }
  const prior = incoming['x-forwarded-for'];
  const chain = [typeof prior === 'string' ? prior : prior?.join(', '), remoteAddress].filter(
    (v): v is string => v !== undefined && v !== '',
  );
  if (chain.length > 0) out['x-forwarded-for'] = chain.join(', ');
  if (typeof incoming.host === 'string') out['x-forwarded-host'] = incoming.host;
  out['x-forwarded-proto'] = incoming['x-forwarded-proto'] ?? 'https';
  return out;
}

/**
 * Headers for a WebSocket upgrade forwarded upstream: the same as `upstreamHeaders`, plus
 * the `Connection: Upgrade` / `Upgrade` pair that a plain request drops as hop-by-hop.
 */
export function upgradeHeaders(
  incoming: IncomingHttpHeaders,
  remoteAddress: string | undefined,
): Record<string, string | string[]> {
  return {
    ...upstreamHeaders(incoming, remoteAddress),
    connection: 'Upgrade',
    upgrade: typeof incoming.upgrade === 'string' ? incoming.upgrade : 'websocket',
  };
}

/** The raw HTTP/1.1 response head (status line + headers) to write on the client socket. */
export function responseHead(
  statusCode: number,
  statusMessage: string | undefined,
  rawHeaders: readonly string[],
): string {
  const lines = [`HTTP/1.1 ${String(statusCode)} ${statusMessage ?? ''}`.trimEnd()];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    lines.push(`${rawHeaders[i] ?? ''}: ${rawHeaders[i + 1] ?? ''}`);
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
}
