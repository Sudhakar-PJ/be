// Target file: 01-saas-api/backend/src/app.ts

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
import { authRouter } from "./modules/auth/auth.routes";
import { healthRouter } from "./modules/health/health.routes";
import { healthController } from "./modules/health/health.controller";
import { projectRouter } from "./modules/projects/project.routes";
import { taskRouter } from "./modules/tasks/task.routes";
import { patRouter } from "./modules/pats/pat.routes";
import { webhookRouter } from "./modules/webhooks/webhook.routes";
import { metricsMiddleware } from "./middleware/metrics.middleware";
import { register } from "./metrics/registry";
import { apiRateLimiter } from "./middleware/rate-limiter";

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
    ],
  }),
);
app.use(compression());
app.use(express.json({ limit: "1mb" }));
app.use(hpp());
app.use(cookieParser());

// Global API rate limiter for /api/v1 routes
app.use("/api/v1", apiRateLimiter);

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/projects", projectRouter);
app.use("/api/v1/tasks", taskRouter);
app.use("/api/v1/pats", patRouter);
app.use("/api/v1/webhooks", webhookRouter);

// Prometheus scraping endpoint
app.get(
  "/metrics",
  asyncHandler(async (_req: Request, res: Response) => {
    res.setHeader("Content-Type", register.contentType);
    res.send(await register.metrics());
  }),
);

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
