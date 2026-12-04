import crypto from "crypto";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const keypair1 = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const keypair2 = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const mockEnv = vi.hoisted(() => ({
  JWT_KEY_ID: "k1",
  JWT_ACCESS_PRIVATE_KEY: "",
  JWT_ACCESS_PUBLIC_KEY: "",
  JWT_ACCESS_EXPIRES_IN: "15m",
  JWT_ISSUER: "saas-api",
  JWT_AUDIENCE: "saas-api-users",
})) as {
  JWT_KEY_ID: string;
  JWT_ACCESS_PRIVATE_KEY: string;
  JWT_ACCESS_PUBLIC_KEY: string;
  JWT_ACCESS_EXPIRES_IN: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  JWT_PREVIOUS_KEY_ID?: string;
  JWT_ACCESS_PREVIOUS_PUBLIC_KEY?: string;
};

vi.mock("../../src/config/env", () => ({
  env: mockEnv,
}));

import { UnauthorizedError } from "../../src/lib/apiError";
import { getPublicJwks, signAccessToken, verifyAccessToken } from "../../src/lib/crypto";

describe("0.22 JWT Key Rotation (kid, iss, aud & JWKS)", () => {
  beforeEach(() => {
    mockEnv.JWT_KEY_ID = "k1";
    mockEnv.JWT_ACCESS_PRIVATE_KEY = keypair1.privateKey;
    mockEnv.JWT_ACCESS_PUBLIC_KEY = keypair1.publicKey;
    mockEnv.JWT_ISSUER = "saas-api";
    mockEnv.JWT_AUDIENCE = "saas-api-users";
    delete mockEnv.JWT_PREVIOUS_KEY_ID;
    delete mockEnv.JWT_ACCESS_PREVIOUS_PUBLIC_KEY;
  });

  it("rotates from k1 to k2 without invalidating active k1 user sessions, and exposes both in JWKS", () => {
    // 1. User logs in under k1
    const tokenK1 = signAccessToken({ sub: "user-1", email: "alice@example.com" });
    const decodedHeader = jwt.decode(tokenK1, { complete: true })?.header;
    expect(decodedHeader?.kid).toBe("k1");

    // 2. Rotate active signing key to k2 while keeping k1 as previous public key
    mockEnv.JWT_KEY_ID = "k2";
    mockEnv.JWT_ACCESS_PRIVATE_KEY = keypair2.privateKey;
    mockEnv.JWT_ACCESS_PUBLIC_KEY = keypair2.publicKey;
    mockEnv.JWT_PREVIOUS_KEY_ID = "k1";
    mockEnv.JWT_ACCESS_PREVIOUS_PUBLIC_KEY = keypair1.publicKey;

    // Existing k1 token MUST still verify (zero forced logouts!)
    const verifiedK1 = verifyAccessToken(tokenK1);
    expect(verifiedK1.sub).toBe("user-1");

    // New logins sign with k2 and also verify
    const tokenK2 = signAccessToken({ sub: "user-2", email: "bob@example.com" });
    expect(jwt.decode(tokenK2, { complete: true })?.header.kid).toBe("k2");
    expect(verifyAccessToken(tokenK2).sub).toBe("user-2");

    // JWKS exposes both active public keys
    const jwks = getPublicJwks();
    expect(jwks.keys.map((k) => k.kid)).toEqual(["k2", "k1"]);
    expect(jwks.keys[0]?.alg).toBe("RS256");
    expect(jwks.keys[0]?.use).toBe("sig");

    // 3. Once k1 is retired, tokenK1 is rejected
    delete mockEnv.JWT_PREVIOUS_KEY_ID;
    delete mockEnv.JWT_ACCESS_PREVIOUS_PUBLIC_KEY;
    expect(() => verifyAccessToken(tokenK1)).toThrow(UnauthorizedError);
  });

  it("rejects tokens with mismatched issuer or audience", () => {
    const wrongIssuerToken = jwt.sign(
      { sub: "user-1", email: "alice@example.com" },
      keypair1.privateKey,
      {
        algorithm: "RS256",
        keyid: "k1",
        issuer: "evil-other-service",
        audience: "saas-api-users",
        expiresIn: "15m",
      },
    );

    expect(() => verifyAccessToken(wrongIssuerToken)).toThrow(UnauthorizedError);
  });
});
