/**
 * statement_timeout for a chain append. The pool default (10s) is too short for the
 * tenant chain lock under heavy audit writes; the outbox relay waits slightly longer
 * than this (RELAY_AUDIT_TIMEOUT_MS) so Postgres, not the relay, decides first.
 */
export const AUDIT_CHAIN_STATEMENT_TIMEOUT_MS = 14_000;
