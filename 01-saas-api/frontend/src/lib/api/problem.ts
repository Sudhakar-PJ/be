// RFC 9457 problem details from the backend, as one error type the whole app branches on.
// Branch on `code`, never on `status` alone or the message text: one 401 can mean
// "refresh", "sign out" or "wrong password".

export interface FieldError {
  /** The server's zod path, request part first: "body.title", "query.limit". */
  field: string;
  message: string;
}

interface ApiProblemInit {
  status: number;
  code: string;
  title: string;
  detail?: string | undefined;
  correlationId?: string | undefined;
  errors?: FieldError[] | undefined;
  retryAfterSeconds?: number | undefined;
  extensions?: Readonly<Record<string, unknown>> | undefined;
  cause?: unknown;
}

export class ApiProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string | undefined;
  /** Users quote this to support. From the body, else the X-Correlation-ID header. */
  readonly correlationId: string | undefined;
  readonly errors: readonly FieldError[];
  /** From the Retry-After header (429, 503, 409 TRANSACTION_CONFLICT). */
  readonly retryAfterSeconds: number | undefined;
  /**
   * The body's other members (RFC 9457 extensions), e.g. `reason` on
   * POLICY_WOULD_LOCK_YOU_OUT. Unknown shape: read each one defensively.
   */
  readonly extensions: Readonly<Record<string, unknown>>;

  constructor(init: ApiProblemInit) {
    super(init.detail ?? init.title, { cause: init.cause });
    this.name = "ApiProblem";
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.detail = init.detail;
    this.correlationId = init.correlationId;
    this.errors = init.errors ?? [];
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.extensions = init.extensions ?? {};
  }
}

export function isApiProblem(error: unknown): error is ApiProblem {
  return error instanceof ApiProblem;
}

/** Retry-After is delta-seconds or an HTTP date. */
export function readRetryAfter(headers: Headers, now = Date.now()): number | undefined {
  const value = headers.get("Retry-After");
  if (value === null || value.trim() === "") return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const STANDARD_MEMBERS = new Set([
  "type",
  "title",
  "status",
  "detail",
  "instance",
  "code",
  "correlationId",
  "errors",
  "stack",
]);

function readExtensions(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([key]) => !STANDARD_MEMBERS.has(key)));
}

function readFieldErrors(value: unknown): FieldError[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (e): e is FieldError =>
      isObject(e) && typeof e.field === "string" && typeof e.message === "string",
  );
}

/**
 * Builds the problem for a non-2xx response whose body was already read (openapi-fetch hands
 * it over parsed). Anything that isn't a problem body (a proxy's HTML error page, an empty
 * 502) becomes UNEXPECTED_RESPONSE, still with the status and correlation ID.
 */
export function problemFromBody(response: Response, body: unknown): ApiProblem {
  const headerId = response.headers.get("X-Correlation-ID") ?? undefined;
  const retryAfterSeconds = readRetryAfter(response.headers);
  if (isObject(body) && typeof body.code === "string" && typeof body.title === "string") {
    return new ApiProblem({
      status: response.status,
      code: body.code,
      title: body.title,
      detail: typeof body.detail === "string" ? body.detail : undefined,
      correlationId: typeof body.correlationId === "string" ? body.correlationId : headerId,
      errors: readFieldErrors(body.errors),
      retryAfterSeconds,
      extensions: readExtensions(body),
    });
  }
  return new ApiProblem({
    status: response.status,
    code: "UNEXPECTED_RESPONSE",
    title: `Unexpected response (HTTP ${response.status})`,
    correlationId: headerId,
    retryAfterSeconds,
  });
}

/** Reads the body of a response nobody has consumed yet (plain fetch calls). */
export async function readProblem(response: Response): Promise<ApiProblem> {
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    // not JSON: falls through to UNEXPECTED_RESPONSE
  }
  return problemFromBody(response, body);
}

/** fetch rejected: offline, DNS, CORS, connection reset. */
export function networkProblem(cause: unknown): ApiProblem {
  return new ApiProblem({
    status: 0,
    code: "NETWORK_ERROR",
    title: "Can't reach the server",
    detail: "Check your connection and try again.",
    cause,
  });
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
