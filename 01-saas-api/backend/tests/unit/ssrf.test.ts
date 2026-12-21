import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/env", () => ({
  env: { ALLOW_PRIVATE_WEBHOOK_URLS: false },
}));
vi.mock("../../src/config/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../src/modules/audit/audit.service", () => ({ auditService: {} }));
vi.mock("../../src/config/database", () => ({}));
vi.mock("../../src/modules/webhooks/webhook.repository", () => ({
  webhookRepository: {},
  WebhookRepository: class {},
}));

import http from "http";
import { type AddressInfo } from "net";
import { request } from "undici";
import { BadRequestError } from "../../src/lib/apiError";
import { validateWebhookUrl } from "../../src/modules/webhooks/webhook.service";
import {
  assertWebhookHostAllowed,
  createSsrfSafeAgent,
  isPrivateOrReservedIp,
} from "../../src/services/webhook-delivery.service";

describe("SSRF private/reserved IP guard", () => {
  it("blocks loopback, RFC 1918, CGNAT, and cloud metadata IPv4 addresses", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("172.31.255.254")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("0.0.0.0")).toBe(true);
  });

  it("blocks IPv6 loopback, link-local, unique-local, and IPv4-mapped private IPs", () => {
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("::")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:169.254.169.254")).toBe(true);
  });

  it("allows legitimate public IPv4 and IPv6 addresses", () => {
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("172.32.0.1")).toBe(false);
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
  });

  it("blocks multicast, reserved, benchmarking, and NAT64 IP ranges", () => {
    expect(isPrivateOrReservedIp("224.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("239.255.255.255")).toBe(true);
    expect(isPrivateOrReservedIp("240.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("198.18.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("198.19.255.254")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b::127.0.0.1")).toBe(true);
  });
});

describe("SSRF guard: bypass forms found in the audit", () => {
  it("classifies expanded, bracketed, IPv4-mapped and IPv4-compatible IPv6 as private", () => {
    expect(isPrivateOrReservedIp("0:0:0:0:0:0:0:1")).toBe(true);
    expect(isPrivateOrReservedIp("[::1]")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:7f00:1")).toBe(true); // 127.0.0.1
    expect(isPrivateOrReservedIp("::ffff:a00:1")).toBe(true); // 10.0.0.1
    expect(isPrivateOrReservedIp("::7f00:1")).toBe(true); // IPv4-compatible 127.0.0.1
    expect(isPrivateOrReservedIp("fd00:ec2::254")).toBe(true); // AWS IMDS over IPv6
    expect(isPrivateOrReservedIp("127.0.0.2")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.170.2")).toBe(true); // ECS credentials
  });

  it("treats anything that is not an IP address as non-public (fail closed)", () => {
    expect(isPrivateOrReservedIp("not-an-ip")).toBe(true);
    expect(isPrivateOrReservedIp("")).toBe(true);
  });

  it("blocks literal private IP hosts at delivery time (the agent lookup never sees them)", () => {
    for (const url of [
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://127.0.0.2/hook",
      "https://2130706433/hook", // decimal 127.0.0.1
      "https://0x7f.1/hook", // hex 127.0.0.1
      "https://169.254.169.254/latest/meta-data",
    ]) {
      expect(() => assertWebhookHostAllowed(url, false), url).toThrow(/SSRF/);
    }
    expect(() => assertWebhookHostAllowed("https://93.184.216.34/hook", false)).not.toThrow();
    expect(() => assertWebhookHostAllowed("https://example.com/hook", false)).not.toThrow();
    expect(() => assertWebhookHostAllowed("https://[::1]/hook", true)).not.toThrow();
  });

  it("rejects private literal IPs and internal hostnames when a subscription is created", () => {
    for (const url of [
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://127.0.0.2/hook",
      "https://0.0.0.0/hook",
      "https://100.64.0.1/hook",
      "https://localhost./hook",
      "https://api.localhost/hook",
      "https://db.internal/hook",
    ]) {
      expect(() => validateWebhookUrl(url), url).toThrow(BadRequestError);
      // Its own code, so a client can put it on the URL field without parsing the text.
      expect(() => validateWebhookUrl(url), url).toThrow(
        expect.objectContaining({ code: "WEBHOOK_URL_NOT_PUBLIC" }) as Error,
      );
    }
    expect(() => validateWebhookUrl("https://hooks.example.com/in")).not.toThrow();
    expect(() => validateWebhookUrl("not a url")).toThrow(
      expect.objectContaining({ code: "INVALID_WEBHOOK_URL" }) as Error,
    );
  });
});

describe("SSRF-safe agent connects to hostname URLs", () => {
  // Regression: Node's autoSelectFamily calls lookup with { all: true }; answering with
  // a single address made every hostname delivery fail with ERR_INVALID_IP_ADDRESS.
  it("delivers to a hostname (not just a literal IP) and still blocks private resolutions", async () => {
    const server = http.createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const allowed = createSsrfSafeAgent(true);
      for (const host of ["localhost", "127.0.0.1"]) {
        const res = await request(`http://${host}:${port}/`, { dispatcher: allowed });
        expect(res.statusCode, host).toBe(200);
        await res.body.text();
      }
      await allowed.close();

      const blocked = createSsrfSafeAgent(false);
      await expect(request(`http://localhost:${port}/`, { dispatcher: blocked })).rejects.toThrow();
      await blocked.close();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
