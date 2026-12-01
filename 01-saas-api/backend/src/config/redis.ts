// Target file: 01-saas-api/backend/src/config/redis.ts

import Redis, { RedisOptions } from "ioredis";
import { env } from "./env";
import { logger } from "./logger";
import { redisConnectedStatus } from "../metrics/redis.metrics";

// BullMQ requires maxRetriesPerRequest: null so blocking worker commands wait across reconnects
export const redisConnectionOptions: RedisOptions = {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  retryStrategy(times: number) {
    const delay = Math.min(times * 100, 3000);
    logger.warn({ attempt: times, delayMs: delay }, "Reconnecting BullMQ Redis client...");
    return delay;
  },
};

// Application-level Redis client (HTTP path: fail fast within 500ms rather than hanging requests)
export const appRedisOptions: RedisOptions = {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  commandTimeout: 500,
  enableReadyCheck: true,
  retryStrategy(times: number) {
    const delay = Math.min(times * 100, 3000);
    logger.warn({ attempt: times, delayMs: delay }, "Reconnecting app Redis client...");
    return delay;
  },
};

export const redis = new Redis(env.REDIS_URL, appRedisOptions);

redis.on("connect", () => {
  logger.debug("Redis socket connection initiated");
});
redis.on("ready", () => {
  logger.info("Redis client connected and ready to accept commands");
  redisConnectedStatus.set(1);
});
redis.on("error", (err: Error) => {
  logger.error({ err: err.message }, "Redis client encountered an error");
  redisConnectedStatus.set(0);
});
redis.on("close", () => {
  logger.warn("Redis client connection closed");
  redisConnectedStatus.set(0);
});

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const response = await redis.ping();
    return response === "PONG";
  } catch (err) {
    logger.error({ err }, "Redis health check ping failed");
    return false;
  }
}

export async function closeRedisConnection(): Promise<void> {
  logger.info("Closing Redis connection...");
  await redis.quit();
  logger.info("Redis connection closed cleanly");
}
