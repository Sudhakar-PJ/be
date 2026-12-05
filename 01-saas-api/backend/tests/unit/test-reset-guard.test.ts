import { afterEach, describe, expect, it } from "vitest";
import { assertSafeToReset } from "../integration/global-setup";

describe("integration reset guard (never wipe a shared database)", () => {
  afterEach(() => {
    delete process.env.ALLOW_DESTRUCTIVE_TEST_RESET;
  });

  it("allows local targets", () => {
    expect(() => assertSafeToReset("postgres://u:p@localhost:5432/app", "postgres")).not.toThrow();
    expect(() => assertSafeToReset("redis://127.0.0.1:6379", "redis")).not.toThrow();
  });

  it("allows a remote Postgres database whose name says it is a test database", () => {
    expect(() =>
      assertSafeToReset("postgres://u:p@db.example.com/saas_test", "postgres"),
    ).not.toThrow();
  });

  it("refuses remote databases and remote Redis by default", () => {
    expect(() => assertSafeToReset("postgres://u:p@ep-x.neon.tech/neondb", "postgres")).toThrow();
    expect(() => assertSafeToReset("rediss://default:x@foo.upstash.io:6379", "redis")).toThrow();
  });

  it("honours the explicit opt-in", () => {
    process.env.ALLOW_DESTRUCTIVE_TEST_RESET = "true";
    expect(() =>
      assertSafeToReset("postgres://u:p@ep-x.neon.tech/neondb", "postgres"),
    ).not.toThrow();
  });
});
