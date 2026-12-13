import { LOCAL_STACK, test } from "./test";

export { LOCAL_STACK };

export const BASE_URL = LOCAL_STACK ? "http://localhost:3100" : "http://localhost:3000";
export const MAIL_CATCHER = "http://127.0.0.1:4199";

/**
 * Journeys that create accounts. On the local stack they always run (its database is
 * disposable). Against the dev backend they write to its database (Neon), so they run only
 * when asked: E2E_WRITES=1.
 */
export function requireWrites() {
  // Setup may wait out the credential rate limit once (support/api.ts).
  test.describe.configure({ timeout: 120_000 });
  test.skip(
    !LOCAL_STACK && process.env.E2E_WRITES !== "1",
    "Creates accounts in the dev backend's database: run with E2E_WRITES=1, or use npm run e2e:stack",
  );
}

/** Journeys that open an emailed link: only the local stack catches mail. */
export function requireMail() {
  requireWrites();
  test.skip(!LOCAL_STACK, "Reads emails from the mail catcher: run with npm run e2e:stack");
}

/**
 * How long to wait for a sign-up or sign-in to finish. Password hashing plus the round trips
 * to the database take 3–5 s on the dev backend (Neon) when tests run in parallel.
 */
export const AUTH_MS = 15_000;
