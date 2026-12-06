import pino, { type LoggerOptions } from "pino";
import { env } from "./env";
import { getCorrelationId } from "../lib/context";

const isDevelopment = env.NODE_ENV === "development";

const loggerOptions: LoggerOptions = {
  level: env.LOG_LEVEL,
  formatters: {
    level: (label) => ({ level: label }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,

  mixin() {
    const correlationId = getCorrelationId();
    return correlationId ? { correlationId } : {};
  },
  redact: {
    // Defense in depth: request-logger also strips these in its serializer. Both the
    // default key (`req`) and pino-http's renamed key (`request`) are covered.
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "request.headers.authorization",
      "request.headers.cookie",
      'response.headers["set-cookie"]',
      'res.headers["set-cookie"]',
      "password",
      "passwordHash",
      "token",
      "refreshToken",
      "accessToken",
    ],
    censor: "[REDACTED]",
  },
  ...(isDevelopment && {
    transport: {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "HH:MM:ss Z",
        ignore: "pid,hostname",
        singleLine: true,
      },
    },
  }),
};

export const logger = pino(loggerOptions);
