/* global __ENV */
// Runtime configuration, all from environment variables (k6 run -e NAME=value).

export const BASE_URL = (__ENV.BASE_URL || "http://localhost:4000").replace(/\/+$/, "");

export const IS_LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal)(:|\/|$)/.test(
  BASE_URL,
);

/**
 * Give each virtual user its own client IP via X-Forwarded-For. The API trusts one proxy
 * hop, so with no proxy in front (local runs) this header IS the client IP, which is how
 * real traffic looks: many users, many IPs. Behind a real proxy (Railway) the proxy appends
 * the true IP and this has no effect, so remote runs come from ONE IP and share its limits.
 */
export const SPOOF_IPS = __ENV.SPOOF_IPS ? __ENV.SPOOF_IPS === "1" : IS_LOCAL;

/**
 * Email-safe mode (default): skip calls that make the API send email (signup, forgot
 * password, resend verification, invitations, assigning tasks). On staging these use the
 * real Resend account (100 emails/day on the free plan). Set ALLOW_EMAIL=1 only against an
 * API running with EMAIL_PROVIDER=mock.
 */
export const EMAIL_SAFE = __ENV.ALLOW_EMAIL !== "1";

/** smoke | load | stress | spike | soak | breakpoint */
export const PROFILE = __ENV.PROFILE || "smoke";

/** Comma-separated scenario names to run (default: all that fit the profile). */
export const ONLY = (__ENV.SCENARIOS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * URL the API should deliver webhooks to. Local: the bundled receiver
 * (npm run loadtest:receiver → http://127.0.0.1:8099/hook). Empty: webhook subscriptions
 * are still created and managed, but pointed at a URL that is then deleted again.
 */
export const WEBHOOK_URL = __ENV.WEBHOOK_URL || "";

/** Multiplier for think time between user actions (0.5 = twice as busy users). */
export const THINK_SCALE = Number(__ENV.THINK_SCALE || 1);

/** Seed file (written by npm run loadtest:seed). A relative path is relative to k6/lib/. */
export const SEED_FILE = __ENV.SEED_FILE || "../../.seed.json";
