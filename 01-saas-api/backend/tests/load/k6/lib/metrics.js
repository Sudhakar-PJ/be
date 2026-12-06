import { Counter, Rate, Trend } from "k6/metrics";

/** A response whose status was not one the calling step expected (real failures). */
export const unexpectedStatus = new Rate("unexpected_status");
/** 5xx responses. The API must stay below a fraction of a percent under any load. */
export const serverErrors = new Rate("server_errors");
/** 429s, wherever they happen (expected in abuse/edge scenarios, a capacity signal elsewhere). */
export const rateLimited = new Counter("rate_limited");
/** 503s from load shedding (DB connection queue saturated). */
export const loadShed = new Counter("load_shed");

/** A user journey that could not complete (e.g. no data to act on, login failed). */
export const journeyFailures = new Counter("journey_failures");
export const loginRetries = new Counter("login_retries");
export const tokenRefreshes = new Counter("token_refreshes");

/** Optimistic-locking conflicts (409/412) hit by concurrent editors, then retried. */
export const occConflicts = new Counter("occ_conflicts");
/** Responses replayed from the idempotency store (X-Cache-Lookup: HIT-IDEMPOTENT). */
export const idempotentReplays = new Counter("idempotent_replays");

/** Each edge-case assertion, tagged with `case`. Threshold: 100% pass. */
export const edgeCasePassed = new Rate("edge_case_passed");

/** Export download time (streams the whole workspace). */
export const exportDuration = new Trend("export_duration", true);
