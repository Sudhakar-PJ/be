import Redis from "ioredis";
import { beforeAll, expect } from "vitest";

beforeAll(async () => {
  const testPath = expect.getState().testPath ?? "";
  if (!testPath.includes("integration") || !process.env.REDIS_URL) {
    return;
  }

  const client = new Redis(process.env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 2000,
  });

  try {
    const keys = await client.keys("rl:*");
    if (keys.length > 0) {
      await client.del(...keys);
    }
  } finally {
    await client.quit();
  }
});
