import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

/**
 * Static export (DECISIONS_LOG M3-1): every page is prebuilt HTML served from a CDN; the
 * backend owns all state and the browser talks to it directly. Consequences handled
 * elsewhere: CSP is injected per page by scripts/postbuild.ts (Next cannot send headers
 * from a static export), dynamic segments are prebuilt once as `_` and the host rewrites
 * to them (out/_redirects), and there is no server, proxy or image optimizer.
 */
const config: NextConfig = {
  output: 'export',
  reactStrictMode: true,
  // MiniPay PRD §5 / LOOPHOLES L12: never publish browser source maps.
  productionBrowserSourceMaps: false,
  images: { unoptimized: true },
  // Workspace packages ship built ESM (dist), nothing to transpile.
  typedRoutes: true,
};

export default createNextIntlPlugin('./src/i18n/request.ts')(config);
