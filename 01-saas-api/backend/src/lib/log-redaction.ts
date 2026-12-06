/**
 * Strips credentials from HTTP request data before it is logged.
 *
 * pino's `redact` paths are tied to the key a request is logged under (pino-http's
 * `customAttributeKeys` renames `req` to `request`), so path-based redaction alone is
 * fragile. These helpers run inside the request serializer instead, so secrets are
 * removed whatever key the request ends up under.
 */

export const REDACTED = "[REDACTED]";

/** Headers that carry credentials (JWTs, PATs, refresh cookies, signatures). */
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "proxy-authorization",
  "x-api-key",
]);

/** Query parameters that carry one-time codes or tokens (e.g. OIDC callback). */
const SENSITIVE_QUERY_PARAMS = new Set([
  "code",
  "state",
  "token",
  "access_token",
  "id_token",
  "refresh_token",
]);

/** Path patterns whose captured segment is a bearer secret (invitation tokens). */
const SENSITIVE_PATH_PATTERNS: RegExp[] = [/^(\/api\/v1\/invitations\/)([^/?#]+)/];

const DUMMY_BASE = "http://redacted.invalid";

export function redactUrl(url: string | undefined): string | undefined {
  if (!url) return url;

  let path = url;
  let search = "";
  const queryStart = url.indexOf("?");
  if (queryStart !== -1) {
    path = url.slice(0, queryStart);
    search = url.slice(queryStart);
  }

  for (const pattern of SENSITIVE_PATH_PATTERNS) {
    path = path.replace(pattern, `$1${REDACTED}`);
  }

  if (search) {
    try {
      const parsed = new URL(search, DUMMY_BASE);
      for (const key of [...parsed.searchParams.keys()]) {
        if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
          parsed.searchParams.set(key, REDACTED);
        }
      }
      search = parsed.search;
    } catch {
      search = `?${REDACTED}`;
    }
  }

  return path + search;
}

function redactRecord(
  record: Record<string, unknown> | undefined,
  isSensitive: (key: string) => boolean,
): Record<string, unknown> | undefined {
  if (!record || typeof record !== "object") return record;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = isSensitive(key.toLowerCase()) ? REDACTED : value;
  }
  return out;
}

export interface SerializedRequestLike {
  url?: string;
  headers?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Returns a copy of a pino-serialized request with credentials removed. */
export function redactSerializedRequest<T extends SerializedRequestLike>(req: T): T {
  return {
    ...req,
    url: redactUrl(req.url),
    headers: redactRecord(req.headers, (k) => SENSITIVE_HEADERS.has(k)),
    query: redactRecord(req.query, (k) => SENSITIVE_QUERY_PARAMS.has(k)),
    params: redactRecord(req.params, (k) => k === "token"),
  };
}
