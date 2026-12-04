import { describe, expect, it } from "vitest";
import { envSchema } from "../../src/config/env";

const baseEnv = {
  PORT: "4000",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_PRIVATE_KEY: "test-private-key",
  JWT_ACCESS_PUBLIC_KEY: "test-public-key",
};

describe("0.28 Environment & Runtime Role Password Hygiene", () => {
  it("rejects the default local app_runtime password when NODE_ENV=production", () => {
    const result = envSchema.safeParse({
      ...baseEnv,
      NODE_ENV: "production",
      DATABASE_URL:
        "postgresql://app_runtime:CHANGE_ME_LOCAL_RUNTIME_PASSWORD@db.example.com:5432/saas_prod",
    });

    expect(result.success).toBe(false);
  });

  it("allows the local app_runtime password in development and test", () => {
    const result = envSchema.safeParse({
      ...baseEnv,
      NODE_ENV: "test",
      DATABASE_URL:
        "postgresql://app_runtime:CHANGE_ME_LOCAL_RUNTIME_PASSWORD@localhost:5432/saas_test",
    });

    expect(result.success).toBe(true);
  });
});
