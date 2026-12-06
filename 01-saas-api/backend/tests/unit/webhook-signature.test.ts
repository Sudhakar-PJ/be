import { describe, expect, it } from "vitest";
import { signWebhookPayload, verifyWebhookSignature } from "../../src/lib/webhook-signature";

describe("webhook HMAC-SHA256 signatures", () => {
  const secret = "whsec_test_secret_1234567890";
  const payload = JSON.stringify({ event: "task.created", id: "task-1" });

  it("signs and verifies a fresh payload", () => {
    const now = Math.floor(Date.now() / 1000);
    const signed = signWebhookPayload(payload, secret, now);

    expect(signed.header).toBe(`t=${now},v1=${signed.signature}`);
    expect(verifyWebhookSignature(payload, signed.header, secret)).toBe(true);
  });

  it("rejects tampered payloads or wrong secrets", () => {
    const signed = signWebhookPayload(payload, secret);

    expect(verifyWebhookSignature(`${payload} `, signed.header, secret)).toBe(false);
    expect(verifyWebhookSignature(payload, signed.header, "wrong_secret")).toBe(false);
  });

  it("rejects malformed signature headers", () => {
    expect(verifyWebhookSignature(payload, "", secret)).toBe(false);
    expect(verifyWebhookSignature(payload, "v1=abc", secret)).toBe(false);
    expect(verifyWebhookSignature(payload, "t=notanumber,v1=abc", secret)).toBe(false);
    expect(verifyWebhookSignature(payload, "t=-5,v1=abc", secret)).toBe(false);
  });

  it("rejects replayed timestamps outside the tolerance window", () => {
    const staleTimestamp = Math.floor(Date.now() / 1000) - 301;
    const staleSigned = signWebhookPayload(payload, secret, staleTimestamp);
    expect(verifyWebhookSignature(payload, staleSigned.header, secret, 300)).toBe(false);

    const futureTimestamp = Math.floor(Date.now() / 1000) + 301;
    const futureSigned = signWebhookPayload(payload, secret, futureTimestamp);
    expect(verifyWebhookSignature(payload, futureSigned.header, secret, 300)).toBe(false);
  });
});
