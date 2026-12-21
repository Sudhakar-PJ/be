import argon2 from "argon2";
import crypto from "crypto";
import jwt, { type VerifyOptions } from "jsonwebtoken";
import { env } from "../config/env";
import { UnauthorizedError } from "./apiError";

// OWASP & RFC 9106 recommended Argon2id baseline configuration
const ARGON2_OPTIONS: argon2.Options & { type: 2 } = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3, // 3 iterations
  parallelism: 4, // 4 parallel threads
  hashLength: 32, // 32-byte raw output
};

export interface AccessTokenPayload {
  sub: string; // User UUID
  email: string;
  role?: string;
  authMethod?: "password" | "oidc";
  /** True only if this session passed an MFA challenge at login (like the OIDC `amr` claim). */
  mfa?: boolean;
  /** Epoch ms of the user's last active authentication (OIDC `auth_time`); refresh keeps it. */
  authTime?: number;
  /**
   * The session family this token belongs to (OIDC `sid`). Stable across refresh
   * rotations, so it identifies "this browser's sign-in" in the sessions list.
   */
  sid?: string;
}

export interface DecodedAccessToken extends AccessTokenPayload {
  jti: string;
  iat: number;
  exp: number;
  issuedAtMs?: number;
}

/**
 * Normalizes PEM keys read from environment variables.
 * Handles escaped newlines ("\n") often present in .env files.
 */
function normalizeKey(key: string): string {
  return key.replace(/\\n/g, "\n");
}

/**
 * Hashes a plaintext password using Argon2id.
 *
 * @param password Plaintext user password
 * @returns Argon2id PHC string
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

/**
 * Verifies a plaintext password against an Argon2id hash.
 * Constant-time comparison is handled internally by Argon2.
 *
 * @param hash Argon2id PHC string from database
 * @param plain Plaintext password submitted by user
 * @returns boolean
 */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export interface PublicJwk extends crypto.JsonWebKey {
  kid: string;
  use: "sig";
  alg: "RS256";
}

function getJwtPublicKeyring(): Map<string, string> {
  const keyring = new Map<string, string>();
  keyring.set(env.JWT_KEY_ID, normalizeKey(env.JWT_ACCESS_PUBLIC_KEY));

  if (env.JWT_ACCESS_PREVIOUS_PUBLIC_KEY) {
    const prevKid = env.JWT_PREVIOUS_KEY_ID ?? "k0";
    if (!keyring.has(prevKid)) {
      keyring.set(prevKid, normalizeKey(env.JWT_ACCESS_PREVIOUS_PUBLIC_KEY));
    }
  }

  return keyring;
}

/**
 * Exposes active public keys as an RFC 7517 JWKS document (`/.well-known/jwks.json`).
 */
export function getPublicJwks(): { keys: PublicJwk[] } {
  const keys: PublicJwk[] = [];
  for (const [kid, pem] of getJwtPublicKeyring()) {
    const jwk = crypto.createPublicKey(pem).export({ format: "jwk" });
    keys.push({
      ...jwk,
      kid,
      use: "sig",
      alg: "RS256",
    });
  }
  return { keys };
}

/**
 * Signs an RS256 Asymmetric JSON Web Token using the active private key + `kid`, `iss`, `aud`.
 */
export function signAccessToken(payload: AccessTokenPayload): string {
  const privateKey = normalizeKey(env.JWT_ACCESS_PRIVATE_KEY);

  const signOptions: jwt.SignOptions = {
    algorithm: "RS256",
    keyid: env.JWT_KEY_ID,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as NonNullable<jwt.SignOptions["expiresIn"]>,
    jwtid: crypto.randomUUID(),
  };

  return jwt.sign({ ...payload, issuedAtMs: Date.now() }, privateKey, signOptions);
}

/**
 * Verifies and decodes an RS256 Asymmetric JWT by matching its header `kid`
 * against the active public keyring and enforcing `iss` + `aud`.
 */
export function verifyAccessToken(
  token: string,
  options?: Omit<VerifyOptions, "algorithms">,
): DecodedAccessToken {
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === "string") {
    throw new UnauthorizedError("Invalid access token", "INVALID_TOKEN");
  }

  const kid = decoded.header.kid;
  const publicKey = kid ? getJwtPublicKeyring().get(kid) : undefined;
  if (!publicKey) {
    throw new UnauthorizedError("Unknown or missing JWT signing key", "INVALID_TOKEN");
  }

  try {
    return jwt.verify(token, publicKey, {
      algorithms: ["RS256"],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      ...options,
    }) as DecodedAccessToken;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new UnauthorizedError("Access token has expired", "TOKEN_EXPIRED");
    }
    if (error instanceof jwt.JsonWebTokenError) {
      throw new UnauthorizedError("Invalid access token", "INVALID_TOKEN");
    }
    throw new UnauthorizedError("Token verification failed", "UNAUTHORIZED");
  }
}

const MFA_TOKEN_AUDIENCE = "saas-api-mfa";

export interface MfaChallengePayload {
  sub: string;
  email: string;
  purpose: "mfa_challenge";
  /** How the first factor was satisfied, carried into the session once MFA passes. */
  authMethod?: "password" | "oidc";
  jti: string;
  exp: number;
}

export function signMfaToken(payload: {
  sub: string;
  email: string;
  authMethod?: "password" | "oidc";
}): string {
  const privateKey = normalizeKey(env.JWT_ACCESS_PRIVATE_KEY);
  return jwt.sign(
    {
      sub: payload.sub,
      email: payload.email,
      purpose: "mfa_challenge",
      authMethod: payload.authMethod ?? "password",
    },
    privateKey,
    {
      algorithm: "RS256",
      keyid: env.JWT_KEY_ID,
      issuer: env.JWT_ISSUER,
      audience: MFA_TOKEN_AUDIENCE,
      expiresIn: "5m",
      jwtid: crypto.randomUUID(),
    },
  );
}

export function verifyMfaToken(token: string): MfaChallengePayload {
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === "string") {
    throw new UnauthorizedError("Invalid MFA challenge token", "INVALID_MFA_TOKEN");
  }

  const kid = decoded.header.kid;
  const publicKey = kid ? getJwtPublicKeyring().get(kid) : undefined;
  if (!publicKey) {
    throw new UnauthorizedError("Unknown or missing MFA signing key", "INVALID_MFA_TOKEN");
  }

  try {
    const verified = jwt.verify(token, publicKey, {
      algorithms: ["RS256"],
      issuer: env.JWT_ISSUER,
      audience: MFA_TOKEN_AUDIENCE,
    }) as MfaChallengePayload;

    if (verified.purpose !== "mfa_challenge") {
      throw new UnauthorizedError("Invalid MFA token purpose", "INVALID_MFA_TOKEN");
    }

    return verified;
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error;
    if (error instanceof jwt.TokenExpiredError) {
      throw new UnauthorizedError("MFA challenge token has expired", "MFA_TOKEN_EXPIRED");
    }
    throw new UnauthorizedError("Invalid MFA challenge token", "INVALID_MFA_TOKEN");
  }
}

/**
 * Generates a cryptographically secure random opaque token (256 bits).
 * Used for Refresh Tokens, Email Verification, and Password Reset tokens.
 *
 * @param bytes Number of random bytes (default: 32 = 256 bits of entropy)
 * @returns Hex-encoded random token string
 */
export function generateRandomToken(bytes: number = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

/**
 * Computes a SHA-256 hash of an opaque token.
 * Stored in PostgreSQL `VARCHAR(64)` columns (`token_hash`).
 *
 * @param token Raw opaque token string
 * @returns 64-character hexadecimal SHA-256 digest
 */
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Generates a 256-bit cryptographically secure random token (64 hex characters)
 * along with its precomputed SHA-256 hash for database persistence.
 */
export function generateOpaqueToken(): { rawToken: string; tokenHash: string } {
  const rawToken = generateRandomToken(32);
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

/**
 * Performs a constant-time comparison of two strings to prevent timing attacks.
 *
 * @param a First string
 * @param b Second string
 * @returns boolean
 */
export function timingSafeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
