/**
 * Content Security Policy and network manifest from one origin list (MiniPay PRD §1.14,
 * §11: "CSP with explicit origins (matches network manifest)"). Pure: used by the build
 * scripts and tests, never shipped to the browser.
 */

export interface NetworkOrigins {
  /** REST API (fetch with credentials). */
  api: string;
  /** Socket.IO endpoint when it differs from the API origin (M4). */
  socket?: string;
  /** JSON-RPC origins the wallet adapter reads from (M3-3). */
  rpc?: readonly string[];
}

export interface ManifestEntry {
  origin: string;
  purpose: string;
}

/** Every origin the app may contact, with why (submission checklist "network manifest"). */
export function networkManifest(origins: NetworkOrigins): ManifestEntry[] {
  const entries: ManifestEntry[] = [
    { origin: 'self', purpose: 'App HTML, JS, CSS, fonts and images (static export)' },
    {
      origin: origins.api,
      purpose:
        origins.socket === origins.api
          ? 'Wordplay API (REST, cookies) and realtime (Socket.IO over WebSocket)'
          : 'Wordplay API (REST, cookies)',
    },
  ];
  if (origins.socket !== undefined && origins.socket !== origins.api) {
    entries.push({ origin: origins.socket, purpose: 'Wordplay realtime (Socket.IO)' });
  }
  for (const rpc of origins.rpc ?? []) entries.push({ origin: rpc, purpose: 'Celo JSON-RPC' });
  return entries;
}

function wsVariant(origin: string): string {
  return origin.replace(/^http/u, 'ws');
}

/**
 * Per-page policy delivered as `<meta http-equiv>` (static export has no response headers
 * of its own). Inline scripts Next.js writes into each page are allowed by hash only; no
 * `unsafe-inline`, no `unsafe-eval`. `frame-ancestors` cannot be set by a meta tag: it is
 * sent as a host header (see `hostHeaders`).
 */
export function pagePolicy(origins: NetworkOrigins, inlineScriptHashes: readonly string[]): string {
  const connect = new Set<string>(["'self'", origins.api]);
  if (origins.socket !== undefined) {
    connect.add(origins.socket);
    connect.add(wsVariant(origins.socket));
  }
  for (const rpc of origins.rpc ?? []) connect.add(rpc);
  const scripts = ["'self'", ...[...new Set(inlineScriptHashes)].map((h) => `'${h}'`)];
  const directives: [string, ...string[]][] = [
    ['default-src', "'self'"],
    ['script-src', ...scripts],
    ['style-src', "'self'"],
    ['img-src', "'self'", 'data:'],
    ['font-src', "'self'"],
    ['connect-src', ...connect],
    ['manifest-src', "'self'"],
    ['worker-src', "'none'"],
    ['frame-src', "'none'"],
    ['object-src', "'none'"],
    ['base-uri', "'none'"],
    ['form-action', "'self'"],
    ['upgrade-insecure-requests'],
  ];
  return directives.map((d) => d.join(' ')).join('; ');
}

/** `sha256-…` source expression for an inline script body, exactly as the browser hashes it. */
export async function scriptHash(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return `sha256-${Buffer.from(digest).toString('base64')}`;
}

/** Headers every response gets from the static host. */
export function hostHeaders(frameAncestors: string): Record<string, string> {
  return {
    'Content-Security-Policy': `frame-ancestors ${frameAncestors}`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
}
