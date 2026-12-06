import { describe, expect, it } from "vitest";
import { generatePat, hashPat, hasRequiredScope, PAT_PREFIX } from "../../src/lib/pat";

describe("PAT generation and scope algebra", () => {
  it("generates a 256-bit CSPRNG token with prefix and deterministic SHA-256 hash", () => {
    const pat = generatePat();

    expect(pat.rawToken.startsWith(PAT_PREFIX)).toBe(true);
    // 32 random bytes = 64 hex chars + prefix length
    expect(pat.rawToken.length).toBe(PAT_PREFIX.length + 64);
    expect(pat.tokenPreview).toBe(
      `${PAT_PREFIX}${pat.rawToken.slice(PAT_PREFIX.length, PAT_PREFIX.length + 4)}...`,
    );
    expect(pat.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(hashPat(pat.rawToken)).toBe(pat.tokenHash);
  });

  it("grants all scopes when wildcard '*' is present", () => {
    expect(hasRequiredScope(["*"], "tasks:write")).toBe(true);
    expect(hasRequiredScope(["*"], "webhooks:write")).toBe(true);
    expect(hasRequiredScope(["*"], "projects:read")).toBe(true);
  });

  it("enforces write-implies-read within the same resource only", () => {
    expect(hasRequiredScope(["tasks:write"], "tasks:read")).toBe(true);
    expect(hasRequiredScope(["projects:write"], "projects:read")).toBe(true);
    expect(hasRequiredScope(["webhooks:write"], "webhooks:read")).toBe(true);

    // Read must NOT imply write
    expect(hasRequiredScope(["tasks:read"], "tasks:write")).toBe(false);
    // Write on one resource must NOT grant read on another
    expect(hasRequiredScope(["projects:write"], "tasks:read")).toBe(false);
  });

  it("supports legacy singular 'task:*' scope normalization", () => {
    expect(hasRequiredScope(["task:write"], "tasks:read")).toBe(true);
    expect(hasRequiredScope(["task:write"], "tasks:write")).toBe(true);
    expect(hasRequiredScope(["task:read"], "tasks:read")).toBe(true);
    expect(hasRequiredScope(["task:read"], "tasks:write")).toBe(false);
  });
});
