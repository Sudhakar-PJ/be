/**
 * Expiry of an access token, in ms since the epoch, or 0 if it can't be read. Only used to
 * time the proactive refresh: no signature check here, the server verifies every request.
 */
export function readTokenExpiry(token: string): number {
  const payload = token.split(".")[1];
  if (!payload) return 0;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const exp: unknown = (JSON.parse(json) as Record<string, unknown>).exp;
    return typeof exp === "number" ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}
