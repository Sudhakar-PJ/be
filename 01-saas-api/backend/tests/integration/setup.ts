import Redis from "ioredis";
import { beforeAll } from "vitest";

const isUnitOnly = process.argv.some((arg) => arg.includes("tests/unit"));

if (!isUnitOnly && process.env.REDIS_URL) {
  beforeAll(async () => {
    const client = new Redis(process.env.REDIS_URL!, {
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
}