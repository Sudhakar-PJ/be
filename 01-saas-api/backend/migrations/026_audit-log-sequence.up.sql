-- Migration 026: order each tenant's audit hash chain by a sequence number, not a clock.
--
-- The chain tip used to be "ORDER BY created_at DESC, id DESC", with created_at taken
-- from the writing app server's clock. With several API/worker replicas, a server whose
-- clock runs a few ms behind could append E2 after E1 with an earlier created_at; the
-- next writer still saw E1 as the tip and linked E3 to it too, forking the chain (and
-- verifyChain then reported tampering). uuidv7 ids are only monotonic within a process,
-- so they cannot break the tie either.
--
-- seq is assigned under the per-tenant advisory lock as tip.seq + 1, and the unique
-- index makes a fork impossible even if that lock were ever bypassed: a second writer
-- with the same seq fails instead of silently branching.

-- audit_logs is FORCE RLS (applies to the owner too) and immutable via trigger, so the
-- one-off backfill temporarily lifts both. DDL is transactional: if anything below
-- fails, the whole migration rolls back and both protections stay in place.
ALTER TABLE audit_logs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_immutable;

ALTER TABLE audit_logs ADD COLUMN seq BIGINT;

-- Existing rows keep the order the chain was verified in so far.
UPDATE audit_logs a
SET seq = ordered.rn
FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY tenant_id ORDER BY created_at ASC, id ASC) AS rn
    FROM audit_logs
) AS ordered
WHERE a.id = ordered.id;

ALTER TABLE audit_logs ALTER COLUMN seq SET NOT NULL;

ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_immutable;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

-- Serves the tip lookup (ORDER BY seq DESC LIMIT 1) and chain verification (seq ASC).
CREATE UNIQUE INDEX uq_audit_logs_tenant_seq ON audit_logs (tenant_id, seq);

-- Immutability: the GDPR exception (actor_id -> NULL) must not be usable to rewrite seq.
CREATE OR REPLACE FUNCTION prevent_audit_log_tampering()
RETURNS TRIGGER AS $$
BEGIN
    -- 1. Allow administrative override if session variable is explicitly set
    IF current_setting('app.allow_audit_log_deletion', true) = 'true' THEN
        RETURN OLD;
    END IF;

    -- 2. Allow GDPR anonymization: actor_id set to NULL when user is deleted (ON DELETE SET NULL)
    -- Requires that all other fields (payload, hashes, seq, action, timestamps) are strictly untouched
    IF TG_OP = 'UPDATE' THEN
        IF NEW.id = OLD.id AND
           NEW.tenant_id = OLD.tenant_id AND
           NEW.seq = OLD.seq AND
           NEW.actor_type = OLD.actor_type AND
           NEW.action = OLD.action AND
           NEW.resource_type = OLD.resource_type AND
           (NEW.resource_id = OLD.resource_id OR (NEW.resource_id IS NULL AND OLD.resource_id IS NULL)) AND
           NEW.payload = OLD.payload AND
           NEW.previous_hash = OLD.previous_hash AND
           NEW.current_hash = OLD.current_hash AND
           NEW.created_at = OLD.created_at AND
           NEW.actor_id IS NULL AND OLD.actor_id IS NOT NULL THEN
            RETURN NEW;
        END IF;

        RAISE EXCEPTION 'Audit log entries are immutable and cannot be updated (table: audit_logs)';
    END IF;

    -- 3. Allow ON DELETE CASCADE when the parent tenant is being deleted in this transaction
    IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
            RETURN OLD;
        END IF;

        RAISE EXCEPTION 'Audit log entries are immutable and cannot be deleted (table: audit_logs)';
    END IF;

    RETURN OLD;
END;
$$ LANGUAGE plpgsql;
