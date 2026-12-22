import crypto from "crypto";
import jwt from "jsonwebtoken";
import { uuidv7 } from "uuidv7";
import { withTransaction } from "../../config/database";
import { securityEventService } from "../security-events/security-event.service";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { redis } from "../../config/redis";
import { BadRequestError, ForbiddenError, UnauthorizedError } from "../../lib/apiError";
import { signMfaToken } from "../../lib/crypto";
import { revokeAllAccessTokensForUser } from "../../lib/revocation";
import {
  invalidateUserAccessCaches,
  revokeUserPatsAcrossTenants,
  type UserAccessCleanupResult,
} from "../../services/user-access.service";
import { userRepository } from "../users/user.repository";
import { authTokenRepository } from "./auth-token.repository";
import { authService, type LoginResult, type RequestMetadata } from "./auth.service";
import { mfaRepository } from "./mfa.repository";
import { oidcRepository } from "./oidc.repository";
import { sessionRepository } from "./session.repository";

export interface OidcProviderConfig {
  clientId: string;
  clientSecret: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  issuer: string;
  redirectUri: string;
  /**
   * Multi-tenant issuers (Microsoft "common") put the tenant id in the `iss` claim.
   * When set, `iss` must equal this template with "{tid}" replaced by the token's `tid`.
   */
  issuerTemplate?: string;
}

interface StoredOidcState {
  provider: string;
  nonce: string;
  codeVerifier: string;
}

interface JwksResponse {
  keys: Array<crypto.JsonWebKey & { kid?: string; kty: string }>;
}

interface OidcIdTokenClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  nonce?: string;
  iss: string;
  aud: string | string[];
  tid?: string;
}

export class OidcService {
  private readonly providers = new Map<string, OidcProviderConfig>();

  constructor() {
    const publicBase = (env.OIDC_REDIRECT_BASE_URL ?? `http://localhost:${env.PORT}`).replace(
      /\/+$/,
      "",
    );
    const base = `${publicBase}/api/v1/auth/oidc`;
    if (process.env.OIDC_GOOGLE_CLIENT_ID && process.env.OIDC_GOOGLE_CLIENT_SECRET) {
      this.providers.set("google", {
        clientId: process.env.OIDC_GOOGLE_CLIENT_ID,
        clientSecret: process.env.OIDC_GOOGLE_CLIENT_SECRET,
        authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
        jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
        issuer: "https://accounts.google.com",
        redirectUri: `${base}/google/callback`,
      });
    }
    if (process.env.OIDC_MICROSOFT_CLIENT_ID && process.env.OIDC_MICROSOFT_CLIENT_SECRET) {
      this.providers.set("microsoft", {
        clientId: process.env.OIDC_MICROSOFT_CLIENT_ID,
        clientSecret: process.env.OIDC_MICROSOFT_CLIENT_SECRET,
        authorizationEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        tokenEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        jwksUri: "https://login.microsoftonline.com/common/discovery/v2.0/keys",
        issuer: "https://login.microsoftonline.com/common/v2.0",
        issuerTemplate: "https://login.microsoftonline.com/{tid}/v2.0",
        redirectUri: `${base}/microsoft/callback`,
      });
    }
  }

  registerProvider(name: string, config: OidcProviderConfig): void {
    this.providers.set(name.toLowerCase(), config);
  }

  /** The providers with a client ID and secret configured, sorted: safe to show anyone. */
  listProviders(): string[] {
    return [...this.providers.keys()].sort();
  }

  private getProvider(name: string): OidcProviderConfig {
    const config = this.providers.get(name.toLowerCase());
    if (!config) {
      throw new BadRequestError(
        `OIDC provider '${name}' is not configured`,
        "OIDC_PROVIDER_NOT_CONFIGURED",
      );
    }
    return config;
  }

  /**
   * Step 1: Generates PKCE verifier/challenge, CSRF state, and replay nonce; stores in Redis (10m TTL).
   */
  async beginLogin(providerName: string): Promise<{ authorizationUrl: string; state: string }> {
    const provider = this.getProvider(providerName);
    const state = crypto.randomBytes(32).toString("hex");
    const nonce = crypto.randomBytes(32).toString("hex");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

    const stored: StoredOidcState = {
      provider: providerName.toLowerCase(),
      nonce,
      codeVerifier,
    };
    await redis.setex(`oidc:state:${state}`, 600, JSON.stringify(stored));

    const url = new URL(provider.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", provider.clientId);
    url.searchParams.set("redirect_uri", provider.redirectUri);
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    return { authorizationUrl: url.toString(), state };
  }

  /**
   * Step 2: Validates CSRF state, exchanges code+PKCE verifier, verifies ID token via provider JWKS
   * and nonce, enforces `email_verified === true` on account linking, and issues local session.
   */
  async handleCallback(
    providerName: string,
    params: { code: string; state: string },
    meta: RequestMetadata = {},
  ): Promise<LoginResult> {
    const normalizedProvider = providerName.toLowerCase();
    const provider = this.getProvider(normalizedProvider);

    // 1. Atomically consume single-use state (blocks CSRF & state replay)
    const rawState = await redis.getdel(`oidc:state:${params.state}`);
    if (!rawState) {
      throw new UnauthorizedError("Invalid or expired OIDC state", "OIDC_INVALID_STATE");
    }
    const storedState = JSON.parse(rawState) as StoredOidcState;
    if (storedState.provider !== normalizedProvider) {
      throw new UnauthorizedError("OIDC state provider mismatch", "OIDC_INVALID_STATE");
    }

    // 2. Exchange authorization code + PKCE code_verifier at token endpoint
    const tokenRes = await fetch(provider.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: params.code,
        redirect_uri: provider.redirectUri,
        client_id: provider.clientId,
        client_secret: provider.clientSecret,
        code_verifier: storedState.codeVerifier,
      }),
    });

    if (!tokenRes.ok) {
      throw new UnauthorizedError("Failed to exchange OIDC authorization code", "OIDC_TOKEN_ERROR");
    }

    const tokenJson = (await tokenRes.json()) as { id_token?: string };
    if (!tokenJson.id_token) {
      throw new UnauthorizedError("OIDC provider did not return an id_token", "OIDC_TOKEN_ERROR");
    }

    // 3. Verify ID token signature against provider's JWKS + iss + aud + nonce
    const claims = await this.verifyIdToken(tokenJson.id_token, provider, storedState.nonce);

    if (!claims.email) {
      throw new UnauthorizedError("OIDC id_token missing email claim", "OIDC_MISSING_EMAIL");
    }

    // 4. Resolve or safely link user identity.
    // Cutoff for revoking the previous holder's access tokens; taken before any new
    // token is issued so the session we create below stays valid.
    const takeoverCutoffMs = Date.now();
    let takeover: UserAccessCleanupResult | null = null;
    const user = await withTransaction(async (client) => {
      const existingIdentity = await oidcRepository.findByProviderSubject(
        normalizedProvider,
        claims.sub,
        client,
      );

      if (existingIdentity) {
        const found = await userRepository.findById(existingIdentity.user_id, client);
        if (!found) {
          throw new UnauthorizedError("Linked user account not found", "UNAUTHORIZED");
        }
        return found;
      }

      if (claims.email_verified !== true) {
        throw new ForbiddenError(
          "OIDC email must be verified before linking or creating an account",
          "OIDC_EMAIL_NOT_VERIFIED",
        );
      }

      let targetUser = await userRepository.findByEmail(claims.email!, client);
      let created = false;
      let unverifiedTakeoverBlocked = false;
      if (!targetUser) {
        created = true;
        targetUser = await userRepository.createOidcUser(
          {
            id: uuidv7(),
            email: claims.email!,
            fullName: claims.name?.trim() || claims.email!.split("@")[0] || "SSO User",
            isVerified: true,
          },
          client,
        );
      } else if (!targetUser.is_verified) {
        // Pre-account-takeover defense: an unverified account may have been registered
        // by an attacker who guessed the victim would later sign in with SSO. The
        // provider just proved email ownership, so the old password and everything
        // issued under it (sessions, PATs, pending verify/reset links) is discarded.
        await userRepository.markVerified(targetUser.id, client);
        await userRepository.clearPasswordHash(targetUser.id, client);
        await sessionRepository.revokeAllForUser(targetUser.id, client);
        await authTokenRepository.invalidateActiveForUser(
          targetUser.id,
          "EMAIL_VERIFICATION",
          client,
        );
        await authTokenRepository.invalidateActiveForUser(targetUser.id, "PASSWORD_RESET", client);
        takeover = await revokeUserPatsAcrossTenants(client, targetUser.id);
        targetUser.is_verified = true;
        targetUser.password_hash = null;
        unverifiedTakeoverBlocked = true;
      }

      await oidcRepository.linkIdentity(
        {
          id: uuidv7(),
          userId: targetUser.id,
          provider: normalizedProvider,
          providerSubject: claims.sub,
          email: claims.email!,
        },
        client,
      );

      if (created) {
        await securityEventService.recordInTransaction(client, {
          userId: targetUser.id,
          eventType: "auth.signup",
          metadata: { authMethod: "oidc", provider: normalizedProvider },
        });
      }
      await securityEventService.recordInTransaction(client, {
        userId: targetUser.id,
        eventType: "auth.sso_identity_linked",
        metadata: { provider: normalizedProvider, newAccount: created, unverifiedTakeoverBlocked },
      });

      return targetUser;
    });

    if (takeover) {
      await revokeAllAccessTokensForUser(user.id, takeoverCutoffMs);
      await invalidateUserAccessCaches(user.id, takeover);
      logger.warn(
        { userId: user.id, provider: normalizedProvider },
        "OIDC login took over an unverified account; prior credentials revoked",
      );
    }

    // 5. SSO does not bypass the user's own second factor.
    if (await mfaRepository.isTotpEnabled(user.id)) {
      return {
        mfaRequired: true,
        mfaToken: signMfaToken({ sub: user.id, email: user.email, authMethod: "oidc" }),
      };
    }

    // 6. Issue local session & access token through the shared path (auth context persisted).
    const session = await authService.issueSessionAndTokens(user, meta, {
      authMethod: "oidc",
      mfaVerified: false,
    });

    logger.info({ userId: user.id, provider: normalizedProvider }, "OIDC login succeeded");
    return { mfaRequired: false, ...session };
  }

  private async verifyIdToken(
    idToken: string,
    provider: OidcProviderConfig,
    expectedNonce: string,
  ): Promise<OidcIdTokenClaims> {
    const decoded = jwt.decode(idToken, { complete: true });
    if (!decoded || typeof decoded === "string") {
      throw new UnauthorizedError("Malformed OIDC id_token", "OIDC_INVALID_ID_TOKEN");
    }

    const kid = decoded.header.kid;
    const jwksRes = await fetch(provider.jwksUri);
    if (!jwksRes.ok) {
      throw new UnauthorizedError("Failed to fetch OIDC provider JWKS", "OIDC_JWKS_ERROR");
    }
    const jwks = (await jwksRes.json()) as JwksResponse;
    const matchingJwk = kid ? jwks.keys.find((k) => k.kid === kid) : jwks.keys[0];

    if (!matchingJwk) {
      throw new UnauthorizedError(
        "No matching JWK found for OIDC id_token",
        "OIDC_INVALID_ID_TOKEN",
      );
    }

    const publicKey = crypto.createPublicKey({ key: matchingJwk, format: "jwk" });

    let verified: OidcIdTokenClaims;
    try {
      verified = jwt.verify(idToken, publicKey, {
        algorithms: ["RS256"],
        // Multi-tenant providers: `iss` is checked against the tid-specific value below.
        ...(provider.issuerTemplate ? {} : { issuer: provider.issuer }),
        audience: provider.clientId,
      }) as OidcIdTokenClaims;
    } catch {
      throw new UnauthorizedError(
        "Invalid OIDC id_token signature or claims",
        "OIDC_INVALID_ID_TOKEN",
      );
    }

    if (provider.issuerTemplate) {
      const tid = verified.tid;
      if (
        !tid ||
        !/^[0-9a-f-]{36}$/i.test(tid) ||
        verified.iss !== provider.issuerTemplate.replace("{tid}", tid)
      ) {
        throw new UnauthorizedError("OIDC id_token issuer mismatch", "OIDC_INVALID_ID_TOKEN");
      }
    }

    if (!verified.nonce || verified.nonce !== expectedNonce) {
      throw new UnauthorizedError(
        "OIDC id_token nonce mismatch (possible replay)",
        "OIDC_INVALID_NONCE",
      );
    }

    return verified;
  }
}

export const oidcService = new OidcService();
