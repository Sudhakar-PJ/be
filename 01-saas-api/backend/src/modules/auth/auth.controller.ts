import crypto from "crypto";
import { type CookieOptions, type Request, type Response } from "express";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { ApiError, BadRequestError, UnauthorizedError } from "../../lib/apiError";
import { authService } from "./auth.service";
import { mfaService } from "./mfa.service";
import { oidcService } from "./oidc.service";
import { emailChangeService } from "../users/email-change.service";
import { assertRecentlyAuthenticated } from "./reauth";
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_OPTIONS,
  extractRequestMetadata,
} from "./refresh-cookie";

/**
 * Binds the OIDC `state` to the browser that started the flow (login-CSRF defense):
 * without it an attacker could hand a victim a callback URL carrying the attacker's
 * own code+state and sign the victim into the attacker's account.
 * SameSite=Lax because the callback is a top-level cross-site redirect from the IdP.
 */
const OIDC_STATE_COOKIE_NAME = "oidc_state";
const OIDC_STATE_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "lax",
  maxAge: 10 * 60 * 1000,
  path: "/api/v1/auth/oidc",
};

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function extractRefreshToken(req: Request): string {
  // Check HttpOnly cookie first, then fall back to JSON body
  const token =
    (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE_NAME] ??
    req.body?.refreshToken;

  if (!token || typeof token !== "string") {
    throw new UnauthorizedError("Refresh token is required", "REFRESH_TOKEN_REQUIRED");
  }

  return token;
}

export class AuthController {
  /**
   * POST /api/v1/auth/signup
   */
  async signup(req: Request, res: Response): Promise<void> {
    const meta = extractRequestMetadata(req);
    const result = await authService.signup(req.body, meta);

    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);

    res.status(201).json({
      status: "success",
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  }

  /**
   * POST /api/v1/auth/login
   */
  async login(req: Request, res: Response): Promise<void> {
    const meta = extractRequestMetadata(req);
    const result = await authService.login(req.body, meta);

    if (result.mfaRequired) {
      res.status(200).json({
        status: "success",
        data: {
          mfaRequired: true,
          mfaToken: result.mfaToken,
        },
      });
      return;
    }

    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);

    res.status(200).json({
      status: "success",
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  }

  /**
   * POST /api/v1/auth/refresh
   */
  async refresh(req: Request, res: Response): Promise<void> {
    const rawToken = extractRefreshToken(req);
    const meta = extractRequestMetadata(req);
    const result = await authService.refresh(rawToken, meta);

    // Set the newly rotated refresh token cookie
    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);

    res.status(200).json({
      status: "success",
      data: {
        accessToken: result.accessToken,
        user: result.user,
      },
    });
  }

  /**
   * POST /api/v1/auth/logout
   */
  async logout(req: Request, res: Response): Promise<void> {
    const refreshToken =
      (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE_NAME] ??
      req.body?.refreshToken;

    if (refreshToken && typeof refreshToken === "string") {
      await authService.logout(refreshToken);
    }

    // Denylist the active Access Token if provided in Authorization header or body
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : (req.body?.accessToken as string | undefined);

    if (bearerToken) {
      await authService.denylistAccessToken(bearerToken);
    }

    const { maxAge: _, ...clearCookieOptions } = REFRESH_COOKIE_OPTIONS;
    res.clearCookie(REFRESH_COOKIE_NAME, clearCookieOptions);

    res.status(200).json({
      status: "success",
      message: "Logged out successfully",
    });
  }

  /**
   * POST /api/v1/auth/resend-verification
   */
  async resendVerification(req: Request, res: Response): Promise<void> {
    const { email } = req.body as { email: string };
    await authService.resendVerification(email);
    res.status(200).json({
      status: "success",
      message: "If an unverified account exists for that email, a verification link has been sent.",
    });
  }

  /**
   * POST /api/v1/auth/verify-email
   */
  /**
   * POST /api/v1/auth/email-change/confirm (public: the token is the proof)
   */
  async confirmEmailChange(req: Request, res: Response): Promise<void> {
    const { token } = req.body as { token: string };
    await emailChangeService.confirm(token);
    res.status(200).json({
      status: "success",
      message: "Email address changed. Sign in with the new address from now on.",
    });
  }

  async verifyEmail(req: Request, res: Response): Promise<void> {
    const { token } = req.body as { token: string };
    await authService.verifyEmail(token);
    res.status(200).json({
      status: "success",
      message: "Email verified successfully.",
    });
  }

  /**
   * POST /api/v1/auth/forgot-password
   */
  async forgotPassword(req: Request, res: Response): Promise<void> {
    const { email } = req.body as { email: string };
    await authService.forgotPassword(email);
    res.status(200).json({
      status: "success",
      message: "If an account exists for that email, a password reset link has been sent.",
    });
  }

  /**
   * POST /api/v1/auth/reset-password
   */
  async resetPassword(req: Request, res: Response): Promise<void> {
    const { token, newPassword } = req.body as { token: string; newPassword: string };
    await authService.resetPassword(token, newPassword);
    const { maxAge: _, ...clearCookieOptions } = REFRESH_COOKIE_OPTIONS;
    res.clearCookie(REFRESH_COOKIE_NAME, clearCookieOptions);
    res.clearCookie(REFRESH_COOKIE_NAME, { path: "/api/v1/auth" });
    res.status(200).json({
      status: "success",
      message: "Password reset successfully. Please log in with your new password.",
    });
  }

  async setupTotp(req: Request, res: Response): Promise<void> {
    const { currentPassword } = (req.body ?? {}) as { currentPassword?: string };
    await assertRecentlyAuthenticated(req, currentPassword);
    const data = await mfaService.setupTotp(req.user!.id, req.user!.email);
    res.status(200).json({ status: "success", data });
  }

  async enableTotp(req: Request, res: Response): Promise<void> {
    const { code, currentPassword } = req.body as { code: string; currentPassword?: string };
    await assertRecentlyAuthenticated(req, currentPassword);
    await mfaService.enableTotp(req.user!.id, code);
    res.status(200).json({ status: "success", message: "TOTP MFA enabled successfully." });
  }

  async disableTotp(req: Request, res: Response): Promise<void> {
    // `password` (not `currentPassword`) for compatibility; SSO-only accounts leave it out
    // and must have signed in recently instead.
    const { password, code } = req.body as { password?: string; code: string };
    await assertRecentlyAuthenticated(req, password);
    await mfaService.disableTotp(req.user!.id, code);
    res.status(200).json({ status: "success", message: "TOTP MFA disabled successfully." });
  }

  async generateBackupCodes(req: Request, res: Response): Promise<void> {
    const { currentPassword } = (req.body ?? {}) as { currentPassword?: string };
    await assertRecentlyAuthenticated(req, currentPassword);
    const codes = await mfaService.generateBackupCodes(req.user!.id);
    res.status(200).json({ status: "success", data: { backupCodes: codes } });
  }

  async verifyMfa(req: Request, res: Response): Promise<void> {
    const { mfaToken, totpCode, backupCode } = req.body as {
      mfaToken: string;
      totpCode?: string;
      backupCode?: string;
    };
    const meta = extractRequestMetadata(req);
    const result = await authService.verifyMfaLogin(mfaToken, { totpCode, backupCode }, meta);

    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);
    res.status(200).json({
      status: "success",
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  }

  /** Public: which SSO buttons the sign-in page should show. Config only, no lookups. */
  oidcProviders(_req: Request, res: Response): void {
    // Changes only with a deploy; a short cache spares a request on every sign-in page view.
    res.setHeader("Cache-Control", "public, max-age=300");
    res.status(200).json({
      status: "success",
      data: { providers: oidcService.listProviders() },
    });
  }

  async oidcStart(req: Request, res: Response): Promise<void> {
    const provider = req.params.provider as string;
    const { authorizationUrl, state } = await oidcService.beginLogin(provider);
    res.cookie(OIDC_STATE_COOKIE_NAME, state, OIDC_STATE_COOKIE_OPTIONS);
    res.status(200).json({
      status: "success",
      data: { authorizationUrl, state },
    });
  }

  async oidcCallback(req: Request, res: Response): Promise<void> {
    if (!env.OIDC_CALLBACK_REDIRECT) {
      await this.oidcCallbackJson(req, res);
      return;
    }

    // Back to the app. The outcome goes in the fragment, which browsers never send to a
    // server (so it stays out of access logs); the access token isn't in it at all: the app
    // gets one from the refresh cookie set here, like on any page load.
    const target = new URL("/sso/callback", env.APP_BASE_URL);
    try {
      const result = await this.completeOidcCallback(req, res);
      if (result.mfaRequired) {
        target.hash = new URLSearchParams({ mfaToken: result.mfaToken }).toString();
      } else {
        res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);
        target.hash = "status=signed-in";
      }
    } catch (err) {
      if (!(err instanceof ApiError)) logger.error({ err }, "OIDC callback failed");
      target.hash = new URLSearchParams({
        error: err instanceof ApiError ? err.code : "OIDC_CALLBACK_FAILED",
      }).toString();
    }
    res.setHeader("Cache-Control", "no-store");
    // The callback URL carries the provider's code: don't hand it to the app as a referrer.
    res.setHeader("Referrer-Policy", "no-referrer");
    res.redirect(303, target.toString());
  }

  private async oidcCallbackJson(req: Request, res: Response): Promise<void> {
    const result = await this.completeOidcCallback(req, res);

    if (result.mfaRequired) {
      res.status(200).json({
        status: "success",
        data: { mfaRequired: true, mfaToken: result.mfaToken },
      });
      return;
    }

    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);
    res.status(200).json({
      status: "success",
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  }

  /** Checks the request against this browser's state cookie, then finishes with the IdP. */
  private async completeOidcCallback(req: Request, res: Response) {
    const provider = req.params.provider as string;
    const code = req.query.code as string | undefined;
    const state = req.query.state as string | undefined;

    if (!code || !state) {
      throw new BadRequestError(
        "Missing required 'code' or 'state' query parameter",
        "OIDC_MISSING_PARAMS",
      );
    }

    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const boundState = cookies?.[OIDC_STATE_COOKIE_NAME];
    res.clearCookie(OIDC_STATE_COOKIE_NAME, { path: OIDC_STATE_COOKIE_OPTIONS.path });
    if (!boundState || !safeEqual(boundState, state)) {
      throw new UnauthorizedError(
        "OIDC state does not match this browser session",
        "OIDC_STATE_MISMATCH",
      );
    }

    const meta = extractRequestMetadata(req);
    return oidcService.handleCallback(provider, { code, state }, meta);
  }
}

export const authController = new AuthController();
