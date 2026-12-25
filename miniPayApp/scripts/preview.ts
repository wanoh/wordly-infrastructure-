/**
 * Local static host for `out/` that behaves like production: `_headers`, `_redirects`
 * rewrites, extensionless `.html`, 404 page. For device QA behind an HTTPS tunnel and smoke
 * tests; not a production server.
 *
 * `API_PROXY=http://localhost:4000` also forwards `/v1/*`, `/health/*` and `/socket.io/*`
 * (WebSocket upgrades included) to that backend, so one tunnel serves app, API and realtime
 * from the same origin (see QA.md).
 */
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { isApiPath, responseHead, upgradeHeaders, upstreamHeaders } from './lib/api-proxy.ts';
import { matchRewrite, type Rewrite } from './lib/static-site.ts';

const OUT = join(import.meta.dirname, '..', 'out');
const PORT = Number(process.env['PORT'] ?? 3000);
const API_PROXY = process.env['API_PROXY'] ? new URL(process.env['API_PROXY']) : undefined;

function forward(target: URL, req: IncomingMessage, res: ServerResponse): void {
  const upstream = request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req.headers, req.socket.remoteAddress),
    },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('API unreachable');
  });
  req.pipe(upstream);
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function parseRewrites(text: string): Rewrite[] {
  return text
    .split('\n')
    .map((l) => l.trim().split(/\s+/u))
    .filter((p): p is [string, string, string] => p.length === 3 && p[2] === '200')
    .map(([from, to]) => ({ from, to }));
}

function parseHeaders(text: string): { path: string; headers: [string, string][] }[] {
  const rules: { path: string; headers: [string, string][] }[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    if (!line.startsWith(' ')) rules.push({ path: line.trim(), headers: [] });
    else {
      const i = line.indexOf(':');
      rules.at(-1)?.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
    }
  }
  return rules;
}

const rewrites = parseRewrites(await readFile(join(OUT, '_redirects'), 'utf8'));
const headerRules = parseHeaders(await readFile(join(OUT, '_headers'), 'utf8'));

async function resolveFile(pathname: string): Promise<string | null> {
  const candidates =
    pathname === '/'
      ? ['index.html']
      : [pathname.slice(1), `${pathname.slice(1)}.html`, `${pathname.slice(1)}/index.html`];
  for (const c of candidates) {
    const file = normalize(join(OUT, c));
    if (!file.startsWith(OUT)) return null;
    if ((await stat(file).catch(() => null))?.isFile()) return file;
  }
  return null;
}

/** Pipes a WebSocket upgrade (Socket.IO) through to the backend. */
function forwardUpgrade(target: URL, req: IncomingMessage, client: Duplex, head: Buffer): void {
  const upstream = request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    method: req.method,
    path: req.url,
    headers: upgradeHeaders(req.headers, req.socket.remoteAddress),
  });
  upstream.on('upgrade', (reply, socket, upstreamHead) => {
    client.write(responseHead(reply.statusCode ?? 101, reply.statusMessage, reply.rawHeaders));
    if (upstreamHead.length > 0) client.write(upstreamHead);
    if (head.length > 0) socket.write(head);
    socket.pipe(client).pipe(socket);
    socket.on('error', () => client.destroy());
    client.on('error', () => socket.destroy());
  });
  // Refused upgrade (e.g. bad Origin): pass the answer on and close.
  upstream.on('response', (reply) => {
    client.end(responseHead(reply.statusCode ?? 502, reply.statusMessage, reply.rawHeaders));
  });
  upstream.on('error', () => client.destroy());
  upstream.end();
}

const server = createServer((req, res) => {
  if (API_PROXY && isApiPath(new URL(req.url ?? '/', 'http://localhost').pathname)) {
    forward(API_PROXY, req, res);
    return;
  }
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    let file = await resolveFile(pathname);
    if (file === null) {
      const target = matchRewrite(pathname, rewrites);
      if (target !== null) file = await resolveFile(target);
    }
    const status = file === null ? 404 : 200;
    file ??= join(OUT, '404.html');
    for (const rule of headerRules) {
      const prefix = rule.path.endsWith('*') ? rule.path.slice(0, -1) : rule.path;
      if (url.pathname.startsWith(prefix)) for (const [k, v] of rule.headers) res.setHeader(k, v);
    }
    res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
    res.writeHead(status);
    res.end(await readFile(file));
  })().catch(() => {
    res.writeHead(500).end();
  });
});
server.on('upgrade', (req: IncomingMessage, client: Duplex, head: Buffer) => {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (API_PROXY && isApiPath(pathname)) forwardUpgrade(API_PROXY, req, client, head);
  else client.destroy();
});
server.listen(PORT, () => {
  const api = API_PROXY ? `, /v1 + /health + /socket.io → ${API_PROXY.origin}` : '';
  console.log(`preview: http://localhost:${String(PORT)} (serving out/${api})`);
});
