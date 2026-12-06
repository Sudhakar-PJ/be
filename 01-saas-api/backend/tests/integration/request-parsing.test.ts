import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "../../src/app";

// Found by the load test's edge cases: body-parser errors used to fall through to a 500.
describe("Malformed request bodies are client errors", () => {
  it("returns 400 MALFORMED_JSON for invalid JSON", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email": "a@example.com", ');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("MALFORMED_JSON");
    expect(res.body.stack).toBeUndefined();
  });

  it("returns 413 PAYLOAD_TOO_LARGE for a body over the 1MB limit", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@example.com", password: "x".repeat(1024 * 1024 + 10) }));

    expect(res.status).toBe(413);
    expect(res.body.code).toBe("PAYLOAD_TOO_LARGE");
  });
});
