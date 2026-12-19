/**
 * A same-site path from a query parameter (`?next=`), or `fallback`.
 * "//host" and "/\host" start with "/" but browsers read them as another
 * site, so they're refused too (same rules as the server's safeReturnTo).
 */
export function safePath(value: string | null | undefined, fallback: string): string {
  if (!value || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(value)) return fallback;
  return value;
}
