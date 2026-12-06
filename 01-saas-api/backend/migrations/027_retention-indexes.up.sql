-- Migration 027: indexes for the retention job (src/services/retention.service.ts).
--
-- Without these, each batched retention DELETE would scan the whole table to find
-- expired rows. sessions grows by one row per refresh (~4/hour per active user), so a
-- full scan gets expensive quickly.
--
-- Note: plain CREATE INDEX briefly blocks writes to the table while it builds. On a
-- large production table, create these by hand with CREATE INDEX CONCURRENTLY first
-- (outside a transaction); IF NOT EXISTS then makes this migration a no-op.

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires_at ON auth_tokens (expires_at);

CREATE INDEX IF NOT EXISTS idx_outbox_processed_at
    ON outbox_events (processed_at)
    WHERE status = 'PROCESSED';

CREATE INDEX IF NOT EXISTS idx_outbox_failed_updated_at
    ON outbox_events (updated_at)
    WHERE status = 'FAILED';

CREATE INDEX IF NOT EXISTS idx_tenant_invitations_tenant_expires
    ON tenant_invitations (tenant_id, expires_at);
