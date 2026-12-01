-- Migration 009: Transactional Outbox Table (Fixes Dual-Write Event Loss)

CREATE TABLE outbox_events (
    id UUID PRIMARY KEY,
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    event_type VARCHAR(64) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED')),
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 10,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_error TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Hot polling partial index: excludes PROCESSED/FAILED rows so scans stay O(pending)
CREATE INDEX idx_outbox_pending_poll
    ON outbox_events (next_attempt_at ASC, created_at ASC)
    WHERE status = 'PENDING';

-- Lease recovery partial index: reclaims rows stuck in PROCESSING if a worker crashes
CREATE INDEX idx_outbox_stale_processing
    ON outbox_events (updated_at ASC)
    WHERE status = 'PROCESSING';

-- Grant DML access to the non-superuser runtime role
GRANT SELECT, INSERT, UPDATE, DELETE ON outbox_events TO app_runtime;