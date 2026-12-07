import { gzipSync } from 'node:zlib';

/**
 * Landing initial JS budget, gzipped. MiniPay PRD §9 says 90 KB, but Next.js 16 + React 19
 * alone ship ~137 KB on every page, so the PO set 150 KB (framework floor + headroom to catch
 * regressions) on 2026-12-07; the real target (LCP ≤ 2.5 s, PageSpeed ≥ 90) is checked on
 * the HTTPS URL during device QA (DECISIONS_LOG M3-1).
 */
export const LANDING_JS_BUDGET_BYTES = 150 * 1024;

/**
 * Strings that only wallet code contains (MINI-002: no wallet module in the landing's
 * initial bundle). Minifiers keep string literals and property names, so these survive.
 */
export const WALLET_MARKERS: readonly RegExp[] = [
  /eth_requestAccounts/u,
  /eth_accounts/u,
  /isMiniPay/u,
  /wagmi/iu,
  /walletconnect/iu,
  /\bethereum\b/u,
  /feeCurrency/u,
];

export function gzipSize(content: string | Uint8Array): number {
  return gzipSync(content, { level: 9 }).byteLength;
}

export interface BundleFile {
  name: string;
  content: string;
}

export interface BundleReport {
  files: { name: string; gzipBytes: number }[];
  totalGzipBytes: number;
  walletHits: { name: string; marker: string }[];
  sourceMapRefs: string[];
}

export function analyse(files: readonly BundleFile[]): BundleReport {
  const report: BundleReport = {
    files: [],
    totalGzipBytes: 0,
    walletHits: [],
    sourceMapRefs: [],
  };
  for (const file of files) {
    const gzipBytes = gzipSize(file.content);
    report.files.push({ name: file.name, gzipBytes });
    report.totalGzipBytes += gzipBytes;
    for (const marker of WALLET_MARKERS) {
      if (marker.test(file.content))
        report.walletHits.push({ name: file.name, marker: marker.source });
    }
    if (/[#@] sourceMappingURL=/u.test(file.content)) report.sourceMapRefs.push(file.name);
  }
  return report;
}

/** Human-readable failures; empty = pass. */
export function violations(report: BundleReport, budget = LANDING_JS_BUDGET_BYTES): string[] {
  const out: string[] = [];
  if (report.totalGzipBytes > budget) {
    out.push(
      `landing JS is ${kb(report.totalGzipBytes)} gzipped, over the ${kb(budget)} budget (DECISIONS_LOG M3-1)`,
    );
  }
  for (const hit of report.walletHits) {
    out.push(`wallet code in the landing bundle: ${hit.name} matches /${hit.marker}/ (MINI-002)`);
  }
  for (const name of report.sourceMapRefs) {
    out.push(`${name} references a source map (no public source maps, MiniPay PRD §5)`);
  }
  return out;
}

export function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}
