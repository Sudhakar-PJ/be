import crypto from "crypto";
import jwt from "jsonwebtoken";
import { uuidv7 } from "uuidv7";
import { withTransaction } from "../../config/database";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { redis } from "../../config/redis";
import { BadRequestError, ForbiddenError, UnauthorizedError } from "../../lib/apiError";
import { generateOpaqueToken, signAccessToken } from "../../lib/crypto";
import { userRepository } from "../users/user.repository";
import { type AuthSessionResult, type RequestMetadata } from "./auth.service";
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
}

export class OidcService {
  private readonly providers = new Map<string, OidcProviderConfig>();

  constructor() {
    const base = `http://localhost:${env.PORT}/api/v1/auth/oidc`;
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
        redirectUri: `${base}/microsoft/callback`,
      });
    }
  }

  registerProvider(name: string, config: OidcProviderConfig): void {
    this.providers.set(name.toLowerCase(), config);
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
  ): Promise<AuthSessionResult> {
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

    // 4. Resolve or safely link user identity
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
      if (!targetUser) {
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
        await userRepository.markVerified(targetUser.id, client);
        targetUser.is_verified = true;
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

      return targetUser;
    });

    // 5. Issue local session & RS256 access token tagged authMethod: "oidc"
    const sessionId = uuidv7();
    const familyId = uuidv7();
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

    await sessionRepository.create({
      id: sessionId,
      userId: user.id,
      tokenHash,
      familyId,
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      authMethod: "oidc",
    });

    logger.info({ userId: user.id, provider: normalizedProvider }, "OIDC login succeeded");

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        isVerified: user.is_verified,
        createdAt: user.created_at,
      },
      accessToken,
      rawRefreshToken: rawToken,
    };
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
        issuer: provider.issuer,
        audience: provider.clientId,
      }) as OidcIdTokenClaims;
    } catch {
      throw new UnauthorizedError(
        "Invalid OIDC id_token signature or claims",
        "OIDC_INVALID_ID_TOKEN",
      );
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
