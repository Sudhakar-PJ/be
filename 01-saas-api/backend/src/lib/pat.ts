import crypto from "crypto";

/**
 * Standard prefix for Personal Access Tokens.
 * Enables automated secret scanning by tools like GitHub Secret Scanning.
 */
export const PAT_PREFIX = "pat_live_";

/**
 * Granular permission scopes supported by the platform.
 */
export const VALID_PAT_SCOPES = [
  "*",
  "tasks:read",
  "tasks:write",
  "issues:read",
  "issues:write",
  "projects:read",
  "projects:write",
  // Lets a token list the workspace's members. There's no members:write: changing who is
  // in a workspace needs a signed-in person. Tokens made before it was dropped keep it, and
  // write still implies read.
  "members:read",
  "webhooks:read",
  "webhooks:write",
  "webhooks:admin",
  "task:read",
  "task:write",
] as const;

export type PatScope = (typeof VALID_PAT_SCOPES)[number];

export interface GeneratedPat {
  rawToken: string;
  tokenHash: string;
  tokenPreview: string;
}

/**
 * Generates a high-entropy Personal Access Token.
 *
 * Uses Node.js crypto.randomBytes(32) which pulls from the OS CSPRNG
 * (Cryptographically Secure Pseudo-Random Number Generator, e.g. /dev/urandom or Windows BCryptGenRandom).
 * 32 bytes = 256 bits of entropy (2^256 possible combinations), rendering brute-force attacks impossible.
 */
export function generatePat(): GeneratedPat {
  const entropy = crypto.randomBytes(32).toString("hex");
  const rawToken = `${PAT_PREFIX}${entropy}`;
  const tokenPreview = `${PAT_PREFIX}${entropy.slice(0, 4)}...`;

  const tokenHash = hashPat(rawToken);

  return {
    rawToken,
    tokenHash,
    tokenPreview,
  };
}

/**
 * Computes the deterministic SHA-256 hash of an incoming plaintext token.
 * This is used during authentication to perform a fast O(1) indexed lookup in PostgreSQL.
 */
export function hashPat(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Verifies if an incoming token's assigned scopes satisfy the required scope.
 *
 * Logic:
 * 1. The wildcard scope '*' satisfies all permissions.
 * 2. Exact match satisfies the permission.
 * 3. Specific resource write (e.g. 'tasks:write') also satisfies 'tasks:read'.
 */
export function hasRequiredScope(
  tokenScopes: readonly string[] | string[],
  requiredScope: PatScope,
): boolean {
  if (tokenScopes.includes("*")) return true;
  if (tokenScopes.includes(requiredScope)) return true;

  const normalize = (scope: string): string =>
    scope.replace(/^task:/, "tasks:").replace(/^issues:/, "tasks:");
  const normalizedRequired = normalize(requiredScope);
  const normalizedTokens = tokenScopes.map(normalize);

  if (normalizedTokens.includes(normalizedRequired)) return true;

  // webhooks:admin implies webhooks:read and webhooks:write
  if (normalizedRequired.startsWith("webhooks:") && normalizedTokens.includes("webhooks:admin")) {
    return true;
  }

  // resource:write implies resource:read
  if (normalizedRequired.endsWith(":read")) {
    const resource = normalizedRequired.split(":")[0];
    if (normalizedTokens.includes(`${resource}:write`)) {
      return true;
    }
  }

  return false;
}
