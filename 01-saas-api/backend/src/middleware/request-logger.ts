import { type IncomingMessage } from "http";
import pinoHttp from "pino-http";
import { logger } from "../config/logger";
import { getCorrelationId } from "../lib/context";
import {
  redactSerializedRequest,
  redactUrl,
  type SerializedRequestLike,
} from "../lib/log-redaction";

/** Express sets originalUrl; routers rewrite req.url, so prefer the original. */
function loggedUrl(req: IncomingMessage): string | undefined {
  return redactUrl((req as IncomingMessage & { originalUrl?: string }).originalUrl ?? req.url);
}

export const requestLogger = pinoHttp({
  logger,
  genReqId: () => getCorrelationId()!,
  customSuccessMessage: (req, res) => {
    return `${req.method} ${loggedUrl(req)} completed with ${res.statusCode}`;
  },
  customErrorMessage: (req, res, err) => {
    return `${req.method} ${loggedUrl(req)} failed with ${res.statusCode}: ${err.message}`;
  },
  customAttributeKeys: {
    req: "request",
    res: "response",
    err: "error",
    responseTime: "durationMs",
  },
  // Wrapped by pino-http around the standard serializer, so it receives the
  // serialized request (url/headers/query/params) and strips credentials from it.
  serializers: {
    req: (req: SerializedRequestLike) => redactSerializedRequest(req),
  },
});
