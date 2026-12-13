/**
 * The ?returnTo= of the login page, made safe: a path on this origin, or the fallback.
 * Unchecked, it is an open redirect: a phishing link that signs the user in and then sends
 * them to a look-alike site.
 */
export function safeReturnTo(raw: unknown, fallback = "/"): string {
  if (typeof raw !== "string" || raw === "") return fallback;
  // "/x" yes; "//evil.com", "/\evil.com", "https://…", "javascript:…" no.
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return fallback;
    // Never send the user back to the sign-in page itself.
    if (url.pathname === "/login") return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}
