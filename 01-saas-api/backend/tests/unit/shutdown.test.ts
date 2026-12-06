import http from "http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGracefulShutdown } from "../../src/lib/shutdown";
import { HealthService } from "../../src/modules/health/health.service";

function listenOnEphemeralPort(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
}

describe("0.27 Graceful Shutdown Drain & Readiness Gate", () => {
  const openServers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      openServers.map(
        (s) =>
          new Promise<void>((resolve) => {
            if (!s.listening) return resolve();
            s.close(() => resolve());
          }),
      ),
    );
    openServers.length = 0;
  });

  it("waits for BOTH apiServer and metricsServer before draining DB/Redis pools", async () => {
    const events: string[] = [];

    // Resolved once the in-flight request is actually inside the handler. Shutdown
    // must only start after that: an accepted-but-unparsed connection counts as idle,
    // and closeIdleConnections() rightly drops it (that was the ECONNRESET flake when
    // a fixed 30ms sleep was used under a loaded parallel test run).
    let markRequestStarted!: () => void;
    const requestStarted = new Promise<void>((resolve) => (markRequestStarted = resolve));

    const apiServer = http.createServer((_req, res) => {
      markRequestStarted();
      setTimeout(() => {
        events.push("api_request_finished");
        res.statusCode = 200;
        res.end("ok");
      }, 120);
    });
    const metricsServer = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end("metrics");
    });
    openServers.push(apiServer, metricsServer);

    const apiPort = await listenOnEphemeralPort(apiServer);
    await listenOnEphemeralPort(metricsServer);

    const health = new HealthService();
    const closeDatabasePool = vi.fn(async () => {
      events.push("db_closed");
    });
    const closeRedisConnection = vi.fn(async () => {
      events.push("redis_closed");
    });
    const shutdownTelemetry = vi.fn(async () => {
      events.push("telemetry_closed");
    });
    const onExit = vi.fn();

    const shutdown = createGracefulShutdown({
      servers: [apiServer, metricsServer],
      markShuttingDown: () => health.setShuttingDown(true),
      closeDatabasePool,
      closeRedisConnection,
      shutdownTelemetry,
      onExit,
      timeoutMs: 5000,
    });

    // Fire an in-flight HTTP request and wait until the server starts processing it
    const inFlightRequest = new Promise<number>((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${apiPort}/slow`, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      });
      req.on("error", reject);
    });

    // Wait until apiServer's handler is processing the request before SIGTERM
    await requestStarted;

    await shutdown("SIGTERM");
    const statusCode = await inFlightRequest;

    expect(statusCode).toBe(200);
    expect(events.indexOf("api_request_finished")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("db_closed")).toBeGreaterThan(events.indexOf("api_request_finished"));
    expect(events.indexOf("redis_closed")).toBeGreaterThan(events.indexOf("api_request_finished"));
    expect(onExit).toHaveBeenCalledWith(0);

    // Readiness must immediately report unhealthy once shutdown begins
    const readiness = await health.checkReadiness();
    expect(readiness.status).toBe("unhealthy");
    expect(readiness.details.database.error).toBe("Server is shutting down");
  });
});
