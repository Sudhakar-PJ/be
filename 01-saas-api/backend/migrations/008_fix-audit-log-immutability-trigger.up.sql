-- Migration 008: Fix Audit Log Immutability Trigger to allow GDPR Erasure & Tenant Cascade Deletions

CREATE OR REPLACE FUNCTION prevent_audit_log_tampering()
RETURNS TRIGGER AS $$
BEGIN
    -- 1. Allow administrative override if session variable is explicitly set
    IF current_setting('app.allow_audit_log_deletion', true) = 'true' THEN
        RETURN OLD;
    END IF;

    -- 2. Allow GDPR anonymization: actor_id set to NULL when user is deleted (ON DELETE SET NULL)
    -- Requires that all other fields (payload, previous_hash, current_hash, action, timestamps) are strictly untouched
    IF TG_OP = 'UPDATE' THEN
        IF NEW.id = OLD.id AND
           NEW.tenant_id = OLD.tenant_id AND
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