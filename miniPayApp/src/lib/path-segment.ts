/**
 * Static export prebuilds each dynamic route once with this segment (e.g. `/r/_`), and the
 * static host rewrites real URLs (`/r/ABC123`) to that page (scripts/postbuild.ts). The page
 * therefore reads its parameter from the browser URL, never from `params`.
 */
export const PLACEHOLDER_SEGMENT = '_';

/**
 * The decoded path segment at `index` (0-based, ignoring the leading slash), or null when
 * missing, the placeholder itself, or not valid percent-encoding.
 */
export function segmentAt(pathname: string, index: number): string | null {
  const raw = pathname.split('/').filter(Boolean)[index];
  if (raw === undefined || raw === PLACEHOLDER_SEGMENT) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
