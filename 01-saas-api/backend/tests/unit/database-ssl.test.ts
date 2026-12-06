import { describe, expect, it } from "vitest";
import { resolveDatabaseSsl } from "../../src/config/database-ssl";

const local = "postgresql://u:p@localhost:5432/db";
const neon = "postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/db";

describe("resolveDatabaseSsl", () => {
  it("auto keeps verified TLS in production and for Neon, none for local dev", () => {
    expect(resolveDatabaseSsl("auto", "production", local)).toEqual({ rejectUnauthorized: true });
    expect(resolveDatabaseSsl("auto", "development", neon)).toEqual({ rejectUnauthorized: true });
    expect(resolveDatabaseSsl("auto", "development", local)).toBe(false);
  });

  it("explicit modes override the environment", () => {
    expect(resolveDatabaseSsl("verify-full", "development", local)).toEqual({
      rejectUnauthorized: true,
    });
    expect(resolveDatabaseSsl("no-verify", "production", local)).toEqual({
      rejectUnauthorized: false,
    });
    expect(resolveDatabaseSsl("disable", "production", neon)).toBe(false);
  });
});
