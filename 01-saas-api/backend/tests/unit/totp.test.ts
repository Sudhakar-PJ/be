import { describe, expect, it } from "vitest";
import {
  buildOtpAuthUri,
  generateBackupCodes,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from "../../src/lib/totp";

// Official RFC 6238 Appendix B SHA-1 test secret: ASCII "12345678901234567890"
const RFC6238_BASE32_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("Sprint 2 (2.2 & 2.4): RFC 6238 TOTP & Backup Codes", () => {
  it("matches official RFC 6238 SHA-1 test vectors", () => {
    expect(generateTotpCode(RFC6238_BASE32_SECRET, 59 * 1000)).toBe("287082");
    expect(generateTotpCode(RFC6238_BASE32_SECRET, 1111111109 * 1000)).toBe("081804");
    expect(generateTotpCode(RFC6238_BASE32_SECRET, 1234567890 * 1000)).toBe("005924");
  });

  it("accepts +/- 30s clock drift and rejects >= 60s drift", () => {
    const nowMs = 1_700_000_000_000;
    const codeNow = generateTotpCode(RFC6238_BASE32_SECRET, nowMs);
    const codePrevStep = generateTotpCode(RFC6238_BASE32_SECRET, nowMs - 30_000);
    const codeNextStep = generateTotpCode(RFC6238_BASE32_SECRET, nowMs + 30_000);
    const codeTooOld = generateTotpCode(RFC6238_BASE32_SECRET, nowMs - 60_000);

    expect(verifyTotpCode(RFC6238_BASE32_SECRET, codeNow, nowMs).valid).toBe(true);
    expect(verifyTotpCode(RFC6238_BASE32_SECRET, codePrevStep, nowMs).valid).toBe(true);
    expect(verifyTotpCode(RFC6238_BASE32_SECRET, codeNextStep, nowMs).valid).toBe(true);
    expect(verifyTotpCode(RFC6238_BASE32_SECRET, codeTooOld, nowMs).valid).toBe(false);
  });

  it("generates valid Base32 secrets, otpauth URIs, and 10 formatted backup codes", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);

    const uri = buildOtpAuthUri("alice@example.com", secret, "SaaS");
    expect(uri).toContain("otpauth://totp/SaaS:alice%40example.com");
    expect(uri).toContain(`secret=${secret}`);

    const codes = generateBackupCodes(10);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) {
      expect(c).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
    }
  });
});
