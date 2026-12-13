import { UnrecoverableError } from "bullmq";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { envSchema } from "../../src/config/env";
import {
  MockEmailTransport,
  ResendEmailTransport,
  type OutgoingEmail,
} from "../../src/services/email/transports";

const email: OutgoingEmail = {
  to: "user@example.com",
  subject: "Hello",
  html: "<p>Hi</p>",
  text: "Hi",
  template: "welcome-email",
  idempotencyKey: "job-123",
  data: { token: "secret" },
};

function fakeFetch(status: number, body: unknown = {}) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
}

describe("ResendEmailTransport", () => {
  it("POSTs the rendered email with auth, idempotency key and tag", async () => {
    const fetchImpl = fakeFetch(200, { id: "msg_1" });
    const transport = new ResendEmailTransport({
      apiKey: "re_test",
      from: "Acme <no-reply@acme.test>",
      replyTo: "support@acme.test",
      fetchImpl,
    });
    await transport.send(email);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test");
    expect(headers["Idempotency-Key"]).toBe("welcome-email/job-123");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      from: "Acme <no-reply@acme.test>",
      to: ["user@example.com"],
      subject: "Hello",
      html: "<p>Hi</p>",
      text: "Hi",
      reply_to: "support@acme.test",
      tags: [{ name: "template", value: "welcome-email" }],
    });
    // Template data (which can contain tokens) is never sent as extra fields.
    expect(JSON.stringify(body)).not.toContain('"data"');
  });

  it("treats 4xx rejections (bad key, unverified domain) as permanent", async () => {
    const transport = new ResendEmailTransport({
      apiKey: "re_bad",
      from: "a@b.test",
      fetchImpl: fakeFetch(403, { name: "validation_error", message: "domain not verified" }),
    });
    const err = await transport.send(email).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toContain("403");
    expect((err as Error).message).toContain("domain not verified");
  });

  it.each([409, 429, 500, 503])("treats %i as retryable", async (status) => {
    const transport = new ResendEmailTransport({
      apiKey: "re_x",
      from: "a@b.test",
      fetchImpl: fakeFetch(status, { message: "try later" }),
    });
    const err = await transport.send(email).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
  });

  it("treats network failures as retryable", async () => {
    const transport = new ResendEmailTransport({
      apiKey: "re_x",
      from: "a@b.test",
      fetchImpl: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    });
    const err = await transport.send(email).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toContain("fetch failed");
  });
});

describe("MockEmailTransport", () => {
  it("records messages for tests and can be cleared", async () => {
    const transport = new MockEmailTransport();
    await transport.send(email);
    expect(transport.getSent()).toHaveLength(1);
    expect(transport.getSent()[0]).toMatchObject({ to: email.to, payload: { token: "secret" } });
    transport.clear();
    expect(transport.getSent()).toHaveLength(0);
  });
});

describe("email environment rules", () => {
  const base = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    REDIS_URL: "redis://localhost:6379",
    JWT_ACCESS_PRIVATE_KEY: "x",
    JWT_ACCESS_PUBLIC_KEY: "y",
  };
  const strongKey = "a".repeat(64);

  it("defaults to the mock provider outside production", () => {
    const parsed = envSchema.parse({ ...base, NODE_ENV: "development" });
    expect(parsed.EMAIL_PROVIDER).toBe("mock");
  });

  it("requires RESEND_API_KEY when EMAIL_PROVIDER=resend", () => {
    const result = envSchema.safeParse({ ...base, EMAIL_PROVIDER: "resend" });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain("RESEND_API_KEY");
  });

  it("refuses the mock provider in production", () => {
    const result = envSchema.safeParse({
      ...base,
      NODE_ENV: "production",
      ENCRYPTION_MASTER_KEY: strongKey,
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain("EMAIL_PROVIDER");
  });

  it("accepts Resend in production", () => {
    const result = envSchema.safeParse({
      ...base,
      NODE_ENV: "production",
      ENCRYPTION_MASTER_KEY: strongKey,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_live",
    });
    expect(result.success).toBe(true);
  });

  it("refuses RESEND_BASE_URL in production", () => {
    const result = envSchema.safeParse({
      ...base,
      NODE_ENV: "production",
      ENCRYPTION_MASTER_KEY: strongKey,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_live",
      RESEND_BASE_URL: "http://127.0.0.1:4199",
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain("RESEND_BASE_URL");
  });

  it("accepts RESEND_BASE_URL outside production", () => {
    const parsed = envSchema.parse({
      ...base,
      NODE_ENV: "development",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "e2e",
      RESEND_BASE_URL: "http://127.0.0.1:4199",
    });
    expect(parsed.RESEND_BASE_URL).toBe("http://127.0.0.1:4199");
  });
});
