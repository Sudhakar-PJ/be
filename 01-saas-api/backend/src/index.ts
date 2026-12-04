import http from "http";
import { shutdownTelemetry } from "./config/telemetry";
import { app } from "./app";
import { closeDatabasePool } from "./config/database";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { closeRedisConnection } from "./config/redis";
import { register } from "./metrics/registry";
import { createGracefulShutdown } from "./lib/shutdown";
import { healthService } from "./modules/health/health.service";

const server = app.listen(env.PORT, () => {
  logger.info(
    { env: env.NODE_ENV, port: env.PORT },
    `🚀 Server listening on http://localhost:${env.PORT}`,
  );
});

// Slowloris & Load-Balancer Keep-Alive Race Hardening
// keepAliveTimeout (65s) > typical LB idle timeout (60s) prevents 502 ECONNRESET races
server.keepAliveTimeout = 65_000;
// headersTimeout must exceed keepAliveTimeout in Node.js to avoid premature socket closure
server.headersTimeout = 66_000;
// Cap total request duration (headers + body) to defend against slow-body attacks
server.requestTimeout = 30_000;

// Internal-only Prometheus metrics server (not exposed on public API port)
const metricsServer = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/metrics") {
    try {
      res.statusCode = 200;
      res.setHeader("Content-Type", register.contentType);
      res.end(await register.metrics());
    } catch (err) {
      logger.error({ err }, "Failed to collect Prometheus metrics");
      res.statusCode = 500;
      res.end("Internal Server Error");
    }
    return;
  }

  res.statusCode = 404;
  res.end("Not Found");
});

metricsServer.listen(env.METRICS_PORT, () => {
  logger.info(
    { metricsPort: env.METRICS_PORT },
    `📊 Internal metrics server listening on :${env.METRICS_PORT}/metrics`,
  );
});

const handleGracefulShutdown = createGracefulShutdown({
  servers: [server, metricsServer],
  markShuttingDown: () => healthService.setShuttingDown(true),
  closeDatabasePool,
  closeRedisConnection,
  shutdownTelemetry,
});

// Intercept Kubernetes / Docker stop signals and terminal interrupts
process.on("SIGTERM", () => void handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void handleGracefulShutdown("SIGINT"));

// Catch unhandled rejections and uncaught exceptions to prevent silent crashes
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled Promise Rejection detected.");
});

process.on("uncaughtException", (error) => {
  logger.fatal({ err: error }, "Uncaught Exception detected. Initiating emergency shutdown.");
  void handleGracefulShutdown("uncaughtException");
});
