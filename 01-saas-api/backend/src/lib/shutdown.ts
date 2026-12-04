import type http from "http";
import { logger } from "../config/logger";

export interface GracefulShutdownDeps {
  servers: readonly http.Server[];
  markShuttingDown: () => void;
  closeDatabasePool: () => Promise<void>;
  closeRedisConnection: () => Promise<void>;
  shutdownTelemetry: () => Promise<void>;
  onExit?: (code: number) => void;
  timeoutMs?: number;
}

function closeHttpServer(server: http.Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }

    server.close((err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });

    // Close idle keep-alive sockets immediately so they don't stall drain for keepAliveTimeout (65s)
    server.closeIdleConnections?.();
  });
}

export function createGracefulShutdown(deps: GracefulShutdownDeps) {
  const {
    servers,
    markShuttingDown,
    closeDatabasePool,
    closeRedisConnection,
    shutdownTelemetry,
    onExit = (code: number) => process.exit(code),
    timeoutMs = 10_000,
  } = deps;

  let isShuttingDown = false;

  return async function handleGracefulShutdown(signal: string): Promise<void> {
    if (isShuttingDown) {
      logger.warn({ signal }, "Shutdown already in progress, ignoring duplicate signal.");
      return;
    }

    isShuttingDown = true;
    markShuttingDown();
    logger.info({ signal }, `Received ${signal}. Initiating graceful shutdown...`);

    const forceExitTimeout = setTimeout(() => {
      logger.error(`Graceful shutdown timed out after ${timeoutMs}ms. Forcing exit.`);
      onExit(1);
    }, timeoutMs);
    forceExitTimeout.unref();

    try {
      // Wait for ALL HTTP servers to finish draining in-flight requests
      await Promise.all(servers.map(closeHttpServer));
      logger.info("All HTTP servers closed. No longer accepting new connections.");

      await closeDatabasePool();
      await closeRedisConnection();
      await shutdownTelemetry();

      clearTimeout(forceExitTimeout);
      logger.info("All resources closed cleanly. Exiting process.");
      onExit(0);
    } catch (error) {
      clearTimeout(forceExitTimeout);
      logger.error({ error }, "Error encountered during graceful shutdown. Forcing exit.");
      onExit(1);
    }
  };
}
