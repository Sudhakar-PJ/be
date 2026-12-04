import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/env", () => ({
  env: {
    ENCRYPTION_MASTER_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  },
}));

import { decryptSecret, encryptSecret } from "../../src/lib/envelope-encryption";

describe("0.23 Envelope Encryption (AES-256-GCM)", () => {
  it("encrypts with a per-record DEK and round-trips plaintext with matching AAD", () => {
    const plaintext = "whsec_super_secret_signing_key_12345";
    const aad = "tenant-1:sub-1";

    const envelope1 = encryptSecret(plaintext, aad);
    const envelope2 = encryptSecret(plaintext, aad);

    expect(envelope1.startsWith("v1:")).toBe(true);
    expect(envelope1).not.toContain(plaintext);
    // Unique random DEK + IV per encryption
    expect(envelope1).not.toBe(envelope2);

    expect(decryptSecret(envelope1, aad)).toBe(plaintext);
    expect(decryptSecret(envelope2, aad)).toBe(plaintext);
  });

  it("rejects decryption when AAD does not match (prevents cross-tenant ciphertext swap)", () => {
    const envelope = encryptSecret("whsec_tenant_a_secret", "tenant-a:sub-1");

    expect(() => decryptSecret(envelope, "tenant-b:sub-1")).toThrow();
  });

  it("rejects tampered ciphertext or auth tag", () => {
    const envelope = encryptSecret("whsec_original", "tenant-a:sub-1");
    const parts = envelope.split(":");
    // Flip a character in the ciphertext payload
    const last = parts[2]!;
    const tampered = `${parts[0]}:${parts[1]}:${last.slice(0, -1)}${last.endsWith("A") ? "B" : "A"}`;

    expect(() => decryptSecret(tampered, "tenant-a:sub-1")).toThrow();
  });
});
