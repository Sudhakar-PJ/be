/* eslint-disable no-console */
import dotenv from "dotenv";
import { z } from "zod";

// Load .env file into process.env
dotenv.config();

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    METRICS_PORT: z.coerce.number().int().positive().default(9100),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    CORS_ORIGIN: z.string().default("http://localhost:3000"),
    /** Public base URL the OIDC providers redirect back to (must match provider config). */
    OIDC_REDIRECT_BASE_URL: z.string().url().optional(),
    /**
     * true: the OIDC callback sets the session cookie and redirects the browser to
     * APP_BASE_URL/sso/callback, with the outcome in the URL fragment. false (default): it
     * answers with JSON, for API clients that drive the flow themselves.
     */
    OIDC_CALLBACK_REDIRECT: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),

    // PostgreSQL Configuration
    DATABASE_URL: z.string().url("DATABASE_URL must be a valid PostgreSQL connection URL"),
    /**
     * TLS to PostgreSQL. auto (default): verified TLS in production or for Neon, none
     * otherwise. verify-full: always verified TLS. no-verify: encrypted but the certificate
     * isn't checked (self-signed certs, e.g. Railway). disable: no TLS (only on a trusted
     * private network, e.g. Railway's internal network or a Docker network on one host).
     */
    DATABASE_SSL_MODE: z.enum(["auto", "verify-full", "no-verify", "disable"]).default("auto"),
    DATABASE_POOL_MIN: z.coerce.number().int().nonnegative().default(2),
    // Per replica. Behind a transaction pooler (Neon -pooler / PgBouncer) the server
    // connection count is bounded by the pooler, so ~20-30 per replica is reasonable.
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(20),
    /** Max ms a request waits for a free pooled connection before failing. */
    DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
    /**
     * Load shedding: once this many requests are already queued for a connection,
     * new API requests get an immediate 503 + Retry-After instead of joining the queue.
     */
    DATABASE_POOL_MAX_WAITING: z.coerce.number().int().positive().default(100),
    /** Fail /ready when PostgreSQL or Redis is down (off by default: see HealthService). */
    READINESS_REQUIRE_DEPENDENCIES: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),

    // Redis Configuration
    REDIS_URL: z.string().url("REDIS_URL must be a valid Redis connection URL"),

    // JWT Configuration (RS256)
    JWT_ACCESS_PRIVATE_KEY: z.string().min(1, "JWT_ACCESS_PRIVATE_KEY is required"),
    JWT_ACCESS_PUBLIC_KEY: z.string().min(1, "JWT_ACCESS_PUBLIC_KEY is required"),
    JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
    JWT_REFRESH_EXPIRES_IN_DAYS: z.coerce.number().int().positive().default(30),
    JWT_KEY_ID: z.string().min(1).default("k1"),
    JWT_ACCESS_PREVIOUS_PUBLIC_KEY: z.string().min(1).optional(),
    JWT_PREVIOUS_KEY_ID: z.string().min(1).optional(),
    JWT_ISSUER: z.string().min(1).default("saas-api"),
    JWT_AUDIENCE: z.string().min(1).default("saas-api-users"),

    // OpenTelemetry Tracing Configuration
    OTEL_TRACING_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((val) => val === "true"),
    OTEL_EXPORTER_OTLP_ENDPOINT: z
      .string()
      .url("OTEL_EXPORTER_OTLP_ENDPOINT must be a valid HTTP URL")
      .default("http://localhost:4318/v1/traces"),

    // Webhook SSRF Guard (default false in ALL environments; set true only for local mock receivers)
    ALLOW_PRIVATE_WEBHOOK_URLS: z
      .enum(["true", "false"])
      .default("false")
      .transform((val) => val === "true"),

    WORKER_METRICS_PORT: z.coerce.number().int().positive().default(9101),
    ENCRYPTION_MASTER_KEY: z
      .string()
      .regex(
        /^[0-9a-fA-F]{64}$/,
        "ENCRYPTION_MASTER_KEY must be a 64-character hex string (32 bytes)",
      )
      .default("0".repeat(64)),

    // Transactional email
    /** "mock" records emails in memory (dev/tests); "resend" sends through the Resend API. */
    EMAIL_PROVIDER: z.enum(["mock", "resend"]).default("mock"),
    RESEND_API_KEY: z.string().min(1).optional(),
    /**
     * Where the Resend transport sends. Unset: Resend's API. Set only by the frontend's E2E
     * stack, to point at its local mail catcher; refused in production.
     */
    RESEND_BASE_URL: z.string().url().optional(),
    /**
     * Sender, e.g. "Acme <no-reply@mail.acme.com>". The domain must be verified in Resend.
     * Until you have one, "onboarding@resend.dev" only delivers to your own Resend account email.
     */
    EMAIL_FROM: z.string().min(3).default("SaaS Platform <onboarding@resend.dev>"),
    EMAIL_REPLY_TO: z.string().email().optional(),
    /** Product name used in email subjects and bodies. */
    APP_NAME: z.string().min(1).default("SaaS Platform"),
    /** Frontend origin that email links point to (verify, reset, invitations, tasks). */
    APP_BASE_URL: z.string().url().default("http://localhost:3000"),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && data.ENCRYPTION_MASTER_KEY === "0".repeat(64)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENCRYPTION_MASTER_KEY"],
        message: "Default all-zero ENCRYPTION_MASTER_KEY is forbidden in production.",
      });
    }
    if (data.EMAIL_PROVIDER === "resend" && !data.RESEND_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RESEND_API_KEY"],
        message: "RESEND_API_KEY is required when EMAIL_PROVIDER=resend.",
      });
    }
    if (data.NODE_ENV === "production" && data.RESEND_BASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RESEND_BASE_URL"],
        message: "RESEND_BASE_URL is for local E2E only; unset it in production.",
      });
    }
    if (data.NODE_ENV === "production" && data.EMAIL_PROVIDER === "mock") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["EMAIL_PROVIDER"],
        message:
          "EMAIL_PROVIDER=mock is forbidden in production: verification, password-reset and invitation emails would never be sent.",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error("❌ Fatal: Invalid or missing environment variables:\n");
    const formatted = result.error.format();

    for (const [key, value] of Object.entries(formatted)) {
      if (key !== "_errors" && value && "_errors" in value) {
        console.error(`  • ${key}: ${(value._errors as string[]).join(", ")}`);
      }
    }

    console.error("\nPlease check your .env file against .env.example.\n");
    process.exit(1);
  }

  return result.data;
}

export const env = loadEnv();
