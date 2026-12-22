import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { ApiError, FieldError, sendProblemDetails } from "../lib/apiError";
import { logger } from "../config/logger";
import { getCorrelationId } from "../lib/context";
import { env } from "../config/env";

interface PgErrorMapping {
  status: number;
  title: string;
  code: string;
  detail: string;
  retryAfterSeconds?: number;
}

/**
 * Unique indexes whose violation has a specific meaning for the client, so a race that
 * slips past a service's own check still answers with the same code as the check.
 */
const UNIQUE_CONSTRAINT_MAP = new Map<string, PgErrorMapping>([
  [
    "idx_tenants_slug",
    {
      status: 409,
      title: "Conflict",
      code: "WORKSPACE_SLUG_TAKEN",
      detail: "Another workspace already uses this URL",
    },
  ],
  [
    "idx_tenant_invitations_pending_email",
    {
      status: 409,
      title: "Conflict",
      code: "INVITATION_ALREADY_PENDING",
      detail: "This address already has a pending invitation",
    },
  ],
  [
    "uq_custom_fields_tenant_key",
    {
      status: 409,
      title: "Conflict",
      code: "CUSTOM_FIELD_KEY_TAKEN",
      detail: "Another field already uses this key",
    },
  ],
  [
    "uq_custom_fields_project_key",
    {
      status: 409,
      title: "Conflict",
      code: "CUSTOM_FIELD_KEY_TAKEN",
      detail: "Another field already uses this key",
    },
  ],
]);

const PG_ERROR_MAP = new Map<string, PgErrorMapping>([
  [
    "22P02",
    {
      status: 400,
      title: "Bad Request",
      code: "INVALID_INPUT_SYNTAX",
      detail: "One or more input parameters have an invalid format",
    },
  ],
  [
    "23503",
    {
      status: 400,
      title: "Bad Request",
      code: "INVALID_REFERENCE",
      detail: "The referenced resource does not exist or is not accessible in this workspace",
    },
  ],
  [
    "23505",
    {
      status: 409,
      title: "Conflict",
      code: "RESOURCE_CONFLICT",
      detail: "A resource with this unique identifier already exists",
    },
  ],
  [
    "23514",
    {
      status: 422,
      title: "Unprocessable Entity",
      code: "CONSTRAINT_VIOLATION",
      detail: "The request violates a domain constraint",
    },
  ],
  [
    "40001",
    {
      status: 409,
      title: "Conflict",
      code: "TRANSACTION_CONFLICT",
      detail: "The request conflicted with a concurrent transaction. Please retry.",
      retryAfterSeconds: 1,
    },
  ],
  [
    "40P01",
    {
      status: 409,
      title: "Conflict",
      code: "DEADLOCK_DETECTED",
      detail: "The request could not complete due to concurrent lock contention. Please retry.",
      retryAfterSeconds: 1,
    },
  ],
]);

export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  const correlationId = getCorrelationId() || "unknown";

  // 1. Zod Validation Errors
  if (err instanceof ZodError) {
    const fieldErrors: FieldError[] = err.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));

    sendProblemDetails(res, {
      title: "Unprocessable Entity",
      status: 422,
      detail: "The request payload failed schema validation",
      instance: req.originalUrl,
      code: "VALIDATION_ERROR",
      correlationId,
      errors: fieldErrors,
    });
    return;
  }

  // 2. Known Operational ApiErrors (BadRequest, NotFound, Unauthorized, etc.)
  if (err instanceof ApiError) {
    if (err.statusCode >= 500) {
      logger.error({ err, correlationId }, `Operational server error: ${err.message}`);
    } else {
      logger.warn({ err: err.detail, statusCode: err.statusCode, correlationId }, err.message);
    }

    sendProblemDetails(res, {
      title: err.message,
      status: err.statusCode,
      detail: err.detail,
      instance: req.originalUrl,
      code: err.code,
      correlationId,
      ...(err.errors && { errors: err.errors }),
      ...(err.extensions && { extensions: err.extensions }),
    });
    return;
  }

  // 3. Client errors raised by body-parser before any route runs (malformed JSON, body over
  //    the size limit, unsupported charset/encoding). They carry `expose` and a 4xx status.
  const httpErr = err as { type?: unknown; status?: unknown; expose?: unknown };
  const httpStatus = typeof httpErr.status === "number" ? httpErr.status : undefined;
  if (
    httpStatus !== undefined &&
    httpStatus >= 400 &&
    httpStatus < 500 &&
    httpErr.expose === true
  ) {
    const BODY_PARSER_ERRORS: Record<string, { code: string; detail: string }> = {
      "entity.parse.failed": {
        code: "MALFORMED_JSON",
        detail: "The request body is not valid JSON",
      },
      "entity.too.large": {
        code: "PAYLOAD_TOO_LARGE",
        detail: "The request body exceeds the size limit",
      },
      "encoding.unsupported": {
        code: "UNSUPPORTED_ENCODING",
        detail: "The request content encoding is not supported",
      },
      "charset.unsupported": {
        code: "UNSUPPORTED_CHARSET",
        detail: "The request charset is not supported",
      },
    };
    const known = typeof httpErr.type === "string" ? BODY_PARSER_ERRORS[httpErr.type] : undefined;
    logger.warn(
      { statusCode: httpStatus, type: httpErr.type, correlationId },
      "Rejected malformed request",
    );

    sendProblemDetails(res, {
      title: httpStatus === 413 ? "Payload Too Large" : "Bad Request",
      status: httpStatus,
      detail: known?.detail ?? "The request could not be processed",
      instance: req.originalUrl,
      code: known?.code ?? "BAD_REQUEST",
      correlationId,
    });
    return;
  }

  // 4. Known PostgreSQL SQLSTATE Errors -> Safe RFC 9457 Responses
  const pgErr = err as { code?: unknown; constraint?: string };
  const pgMapping =
    (pgErr.code === "23505" && pgErr.constraint
      ? UNIQUE_CONSTRAINT_MAP.get(pgErr.constraint)
      : undefined) ?? (typeof pgErr.code === "string" ? PG_ERROR_MAP.get(pgErr.code) : undefined);
  if (pgMapping) {
    logger.warn(
      { pgCode: pgErr.code, constraint: pgErr.constraint, correlationId },
      "Database constraint or concurrency error mapped to RFC 9457 response",
    );

    if (pgMapping.retryAfterSeconds !== undefined) {
      res.setHeader("Retry-After", String(pgMapping.retryAfterSeconds));
    }

    sendProblemDetails(res, {
      title: pgMapping.title,
      status: pgMapping.status,
      detail: pgMapping.detail,
      instance: req.originalUrl,
      code: pgMapping.code,
      correlationId,
    });
    return;
  }

  // 5. Unexpected Programmer Errors
  logger.error(
    {
      err: {
        message: err.message,
        stack: err.stack,
        name: err.name,
      },
      correlationId,
    },
    `Unhandled Exception on ${req.method} ${req.originalUrl}`,
  );

  const isProd = env.NODE_ENV === "production";

  sendProblemDetails(res, {
    title: "Internal Server Error",
    status: 500,
    detail: isProd ? "An unexpected internal server error occurred" : err.message,
    instance: req.originalUrl,
    code: "INTERNAL_SERVER_ERROR",
    correlationId,
    ...(!isProd && { stack: err.stack }),
  });
}
