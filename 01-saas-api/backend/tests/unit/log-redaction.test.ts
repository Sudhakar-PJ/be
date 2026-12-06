import http from "http";
import { Writable } from "stream";
import pino from "pino";
import pinoHttp from "pino-http";
import { describe, expect, it } from "vitest";
import {
  REDACTED,
  redactSerializedRequest,
  redactUrl,
  type SerializedRequestLike,
} from "../../src/lib/log-redaction";

describe("log redaction helpers", () => {
  it("masks invitation tokens in the path and OIDC codes in the query", () => {
    expect(redactUrl("/api/v1/invitations/abc123secret/accept")).toBe(
      `/api/v1/invitations/${REDACTED}/accept`,
    );
    const callback = redactUrl("/api/v1/auth/oidc/google/callback?code=SECRET&state=S2&foo=bar")!;
    expect(callback).not.toContain("SECRET");
    expect(callback).not.toContain("S2");
    expect(callback).toContain("foo=bar");
    expect(redactUrl("/api/v1/projects?limit=10")).toBe("/api/v1/projects?limit=10");
  });

  it("drops credential headers, query params and token route params", () => {
    const out = redactSerializedRequest({
      url: "/api/v1/invitations/tok",
      headers: { authorization: "Bearer x", Cookie: "refreshToken=y", accept: "json" },
      query: { code: "c", page: "2" },
      params: { token: "tok", id: "1" },
    });
    expect(out.headers).toEqual({ authorization: REDACTED, Cookie: REDACTED, accept: "json" });
    expect(out.query).toEqual({ code: REDACTED, page: "2" });
    expect(out.params).toEqual({ token: REDACTED, id: "1" });
  });
});

describe("request logger output (end to end through pino-http)", () => {
  it("never writes bearer tokens, refresh cookies or invitation tokens", async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    // Same shape as src/middleware/request-logger.ts (renamed `request` key).
    const middleware = pinoHttp({
      logger: pino(sink),
      customAttributeKeys: { req: "request", res: "response", err: "error" },
      serializers: { req: (req: SerializedRequestLike) => redactSerializedRequest(req) },
    });

    const server = http.createServer((req, res) => {
      middleware(req, res);
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as { port: number };
    await fetch(
      `http://127.0.0.1:${port}/api/v1/invitations/INVITE_SECRET/accept?code=OIDC_SECRET`,
      {
        headers: { authorization: "Bearer JWT_SECRET", cookie: "refreshToken=RT_SECRET" },
      },
    );
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const output = lines.join("");
    expect(output).toContain('"request"');
    for (const secret of ["JWT_SECRET", "RT_SECRET", "INVITE_SECRET", "OIDC_SECRET"]) {
      expect(output).not.toContain(secret);
    }
  });
});
