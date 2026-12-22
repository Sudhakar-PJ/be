import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";
import { validate } from "../../middleware/validate";
import { authController } from "./auth.controller";
import {
  disableTotpSchema,
  enableTotpSchema,
  reauthOnlySchema,
  forgotPasswordSchema,
  loginSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  signupSchema,
  confirmEmailChangeSchema,
  verifyEmailSchema,
  verifyMfaSchema,
} from "./auth.schemas";
import {
  authRateLimiter,
  sessionRefreshIpRateLimiter,
  sessionRefreshRateLimiter,
} from "../../middleware/rate-limiter";
import { authenticate, requireUserSession } from "../../middleware/authenticate";

const authRouter = Router();

// Session-maintenance routes are registered BEFORE the strict per-IP auth limiter
// below, so they are not counted against it: every active session calls /refresh,
// and many users can share one office IP. They get a per-session limit instead.
authRouter.post(
  "/refresh",
  sessionRefreshIpRateLimiter,
  sessionRefreshRateLimiter,
  asyncHandler((req, res) => authController.refresh(req, res)),
);

authRouter.post(
  "/logout",
  sessionRefreshIpRateLimiter,
  sessionRefreshRateLimiter,
  asyncHandler((req, res) => authController.logout(req, res)),
);

// Public config read (which SSO providers are on), loaded with every sign-in and sign-up
// page: kept off the strict credential limiter like the routes above, so viewing the page
// never spends a sign-in attempt. The global per-IP API limiter still applies.
authRouter.get("/oidc", (req, res) => {
  authController.oidcProviders(req, res);
});

// Everything registered after this line (credential endpoints) is limited per IP.
authRouter.use(authRateLimiter);

authRouter.post(
  "/signup",
  validate(signupSchema),
  asyncHandler((req, res) => authController.signup(req, res)),
);

authRouter.post(
  "/login",
  validate(loginSchema),
  asyncHandler((req, res) => authController.login(req, res)),
);

authRouter.post(
  "/resend-verification",
  validate(resendVerificationSchema),
  asyncHandler((req, res) => authController.resendVerification(req, res)),
);

authRouter.post(
  "/verify-email",
  validate(verifyEmailSchema),
  asyncHandler((req, res) => authController.verifyEmail(req, res)),
);

authRouter.post(
  "/email-change/confirm",
  validate(confirmEmailChangeSchema),
  asyncHandler((req, res) => authController.confirmEmailChange(req, res)),
);

authRouter.post(
  "/forgot-password",
  validate(forgotPasswordSchema),
  asyncHandler((req, res) => authController.forgotPassword(req, res)),
);

authRouter.post(
  "/reset-password",
  validate(resetPasswordSchema),
  asyncHandler((req, res) => authController.resetPassword(req, res)),
);

authRouter.post(
  "/mfa/verify",
  validate(verifyMfaSchema),
  asyncHandler((req, res) => authController.verifyMfa(req, res)),
);

authRouter.post(
  "/mfa/totp/setup",
  authenticate,
  requireUserSession,
  validate(reauthOnlySchema),
  asyncHandler((req, res) => authController.setupTotp(req, res)),
);

authRouter.post(
  "/mfa/totp/enable",
  authenticate,
  requireUserSession,
  validate(enableTotpSchema),
  asyncHandler((req, res) => authController.enableTotp(req, res)),
);

authRouter.post(
  "/mfa/totp/disable",
  authenticate,
  requireUserSession,
  validate(disableTotpSchema),
  asyncHandler((req, res) => authController.disableTotp(req, res)),
);

authRouter.post(
  "/mfa/backup-codes/generate",
  authenticate,
  requireUserSession,
  validate(reauthOnlySchema),
  asyncHandler((req, res) => authController.generateBackupCodes(req, res)),
);

authRouter.get(
  "/oidc/:provider",
  asyncHandler((req, res) => authController.oidcStart(req, res)),
);

authRouter.get(
  "/oidc/:provider/callback",
  asyncHandler((req, res) => authController.oidcCallback(req, res)),
);

export { authRouter };
