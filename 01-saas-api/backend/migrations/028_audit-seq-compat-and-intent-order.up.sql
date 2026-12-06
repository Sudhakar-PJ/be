-- Migration 028: rolling-deploy safety for audit_logs.seq, and ordered audit intents.
--
-- 1. seq backstop trigger.
--    Migration 026 made audit_logs.seq NOT NULL. During a rolling deploy, migrations run
--    while replicas on the previous release keep serving, and their INSERT does not
--    supply seq: without this trigger every audit write from them fails the NOT NULL
--    check (and the old code only logs the error, so the entry is lost).
--    When seq is omitted, assign tip + 1 under the same per-tenant advisory lock the
--    application uses (re-entrant if the caller already holds it, as the old code does),
--    so the value is consistent with app-assigned seqs. Current code always supplies
--    seq, so the trigger is a no-op for it. It can be dropped in a later migration once
--    no pre-026 code can be running.
CREATE OR REPLACE FUNCTION audit_logs_assign_seq()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.seq IS NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('audit_logs:' || NEW.tenant_id::text));
        SELECT COALESCE(MAX(seq), 0) + 1 INTO NEW.seq
        FROM audit_logs
        WHERE tenant_id = NEW.tenant_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_assign_seq
    BEFORE INSERT ON audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION audit_logs_assign_seq();

-- 2. Lookup of a tenant's not-yet-chained audit intents in outbox order. The relay uses
--    it (under the tenant chain lock) to append earlier intents before a later one, so
--    the chain follows outbox order even when several relays race for the lock.
--    Small partial index: rows leave it as soon as they are processed.
CREATE INDEX IF NOT EXISTS idx_outbox_pending_audit_intents
    ON outbox_events (tenant_id, created_at, id)
    WHERE event_type = 'audit.record' AND status IN ('PENDING', 'PROCESSING');
