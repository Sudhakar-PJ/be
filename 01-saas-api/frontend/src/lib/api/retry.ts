// One retry policy for queries and writes. Never retry a 4xx the user has to fix, never loop
// on 429 (Retry-After is shown to the user instead), and only retry a write that carries an
// Idempotency-Key, so a retry can't create the thing twice.

import { isApiProblem } from "./problem";

/** Retries after the first attempt, so at most four requests in all. */
export const MAX_RETRIES = 3;

/** Transient: the same request can succeed in a moment. */
const TRANSIENT = new Set([
  "NETWORK_ERROR",
  "SERVICE_OVERLOADED", // 503 load shedding
  "AUTH_REVOCATION_UNAVAILABLE", // 503: Redis down; the session is fine
  "IDEMPOTENCY_UNAVAILABLE", // 503
  "TRANSACTION_CONFLICT", // 409 serialization failure, Retry-After: 1
  "DEADLOCK_DETECTED", // 409, Retry-After: 1
]);

export function isRetryableRead(error: unknown): boolean {
  return isApiProblem(error) && TRANSIENT.has(error.code);
}

/** Only for writes sent with an Idempotency-Key; anything else must not retry. */
export function isRetryableIdempotentWrite(error: unknown): boolean {
  if (!isApiProblem(error)) return false;
  // The first attempt is still running, or a 4xx's key release hasn't landed yet.
  return error.code === "IDEMPOTENCY_IN_FLIGHT" || TRANSIENT.has(error.code);
}

/** TanStack Query `retry` for GETs. */
export function retryRead(failureCount: number, error: unknown): boolean {
  return failureCount < MAX_RETRIES && isRetryableRead(error);
}

/** TanStack Query `retry` for mutations that send an Idempotency-Key. */
export function retryIdempotentWrite(failureCount: number, error: unknown): boolean {
  return failureCount < MAX_RETRIES && isRetryableIdempotentWrite(error);
}

/**
 * Wait before retry number `attempt` (0-based): Retry-After when the server sent one, else
 * full-jitter exponential backoff, random(0, min(8 s, 500 ms · 2^attempt)).
 */
export function retryDelayMs(attempt: number, error: unknown, random = Math.random): number {
  if (isApiProblem(error)) {
    if (error.retryAfterSeconds !== undefined) {
      // A little jitter, so every client told "1 second" doesn't come back at once.
      return Math.min(error.retryAfterSeconds, 30) * 1000 + Math.floor(random() * 250);
    }
    if (error.code === "IDEMPOTENCY_IN_FLIGHT") return 1000;
  }
  return Math.floor(random() * Math.min(8000, 500 * 2 ** attempt));
}
