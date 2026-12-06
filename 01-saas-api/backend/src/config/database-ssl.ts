import { type ConnectionOptions } from "tls";

export type DatabaseSslMode = "auto" | "verify-full" | "no-verify" | "disable";

/**
 * Resolves the node-postgres `ssl` option from DATABASE_SSL_MODE.
 * `auto` keeps the historical behaviour: verified TLS in production or for Neon.
 */
export function resolveDatabaseSsl(
  mode: DatabaseSslMode,
  nodeEnv: string,
  databaseUrl: string,
): ConnectionOptions | false {
  switch (mode) {
    case "verify-full":
      return { rejectUnauthorized: true };
    case "no-verify":
      return { rejectUnauthorized: false };
    case "disable":
      return false;
    case "auto":
      return nodeEnv === "production" || databaseUrl.includes("neon.tech")
        ? { rejectUnauthorized: true }
        : false;
  }
}
