import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Request, type Response } from "express";
import helmet from "helmet";
import hpp from "hpp";

import { env } from "./config/env";
import { NotFoundError } from "./lib/apiError";
import { asyncHandler } from "./lib/asyncHandler";
import { errorHandler } from "./middleware/errorHandler";
import { correlationMiddleware } from "./middleware/correlation";
import { requestLogger } from "./middleware/request-logger";
import { getPublicJwks } from "./lib/crypto";
import { userRouter } from "./modules/users/user.routes";
import { authRouter } from "./modules/auth/auth.routes";
import { healthRouter } from "./modules/health/health.routes";
import { healthController } from "./modules/health/health.controller";
import { projectRouter } from "./modules/projects/project.routes";
import { taskRouter } from "./modules/tasks/task.routes";
import { patRouter } from "./modules/pats/pat.routes";
import { webhookRouter } from "./modules/webhooks/webhook.routes";
import { metricsMiddleware } from "./middleware/metrics.middleware";
import { apiRateLimiter } from "./middleware/rate-limiter";
import { loadShedder } from "./middleware/load-shedding";
import { invitationRouter, tenantRouter } from "./modules/tenants/tenant.routes";
import { customFieldRouter } from "./modules/custom-fields/custom-field.routes";
import { trashRouter } from "./modules/trash/trash.routes";
import swaggerUi from "swagger-ui-express";
import { buildOpenApiDocument } from "./docs/openapi";

const app = express();

// Trust reverse proxy (e.g. AWS ALB, Cloudflare, Nginx, Docker Ingress)
// Sanitizes req.ip and prevents X-Forwarded-For spoofing attacks
app.set("trust proxy", 1);

app.use(correlationMiddleware);
app.use(metricsMiddleware);
app.use(requestLogger);
app.use(helmet());
app.use(
  cors({
    origin: env.CORS_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Tenant-ID",
      "Idempotency-Key",
      "X-Correlation-ID",
      // Task updates use If-Match for optimistic concurrency; without this the
      // browser's preflight rejects the request.
      "If-Match",
    ],
    // Cross-origin JS can only read CORS-safelisted response headers unless they are
    // exposed here: ETag (for If-Match), rate-limit state, and the correlation id
    // users quote in support requests.
    exposedHeaders: [
      "ETag",
      "X-Correlation-ID",
      "RateLimit-Limit",
      "RateLimit-Remaining",
      "RateLimit-Reset",
      "Retry-After",
      // HIT-IDEMPOTENT on a replayed create: lets a client tell a replay from a fresh 2xx.
      "X-Cache-Lookup",
    ],
  }),
);
app.use(compression());
app.use(express.json({ limit: "1mb" }));
app.use(hpp());
app.use(cookieParser());

// Fail fast with 503 when the DB connection queue is saturated (see load-shedding.ts).
// Runs before the rate limiter so a request the server refused doesn't use up quota.
app.use("/api/v1", loadShedder);
// Global API rate limiter for /api/v1 routes
app.use("/api/v1", apiRateLimiter);

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/users", userRouter);
app.use("/api/v1/tenants", tenantRouter);
app.use("/api/v1/invitations", invitationRouter);
app.use("/api/v1/projects", projectRouter);
app.use("/api/v1/tasks", taskRouter);
app.use("/api/v1/custom-fields", customFieldRouter);
app.use("/api/v1/pats", patRouter);
app.use("/api/v1/webhooks", webhookRouter);
app.use("/api/v1/trash", trashRouter);

// Public JWKS discovery endpoint for RS256 key rotation
app.get("/.well-known/jwks.json", (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.status(200).json(getPublicJwks());
});

const openApiDocument = buildOpenApiDocument();
app.get("/openapi.json", (_req: Request, res: Response) => {
  res.status(200).json(openApiDocument);
});
app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));

// Health & Readiness Probes (Root & Versioned paths for Kubernetes / Cloud Run)
app.use("/api/v1/health", healthRouter);
app.use("/health", healthRouter);
app.get("/api/v1/ready", asyncHandler(healthController.getReady));
app.get("/ready", asyncHandler(healthController.getReady));

app.use((req: Request, _res: Response) => {
  throw new NotFoundError(`Route ${req.method} ${req.originalUrl} not found`);
});

app.use(errorHandler);

export { app };
