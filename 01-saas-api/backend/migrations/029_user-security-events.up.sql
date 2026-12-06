-- Migration 029: account-level security event log.
--
-- audit_logs is per tenant (tenant_id NOT NULL, hash-chained per tenant). Account events
-- have no tenant: sign-ins, failed sign-ins, password changes/resets, MFA changes,
-- session revocation, refresh-token reuse, account anonymisation. They go here.
--
-- Integrity model: the runtime role may only INSERT and SELECT (UPDATE/DELETE are
-- revoked, overriding migration 007's default privileges), and a trigger rejects
-- changes from anyone else too. The only sanctioned changes go through two narrow
-- SECURITY DEFINER functions: retention purge and GDPR PII scrub.

CREATE TABLE security_events (
    id          UUID PRIMARY KEY,
    -- NULL for failed sign-ins on unknown emails, and after the user row is removed.
    user_id     UUID REFERENCES users (id) ON DELETE SET NULL,
    event_type  VARCHAR(64) NOT NULL,
    ip_address  VARCHAR(45),
    user_agent  TEXT,
    metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- "My account activity" (newest first, keyset) and per-user investigations.
CREATE INDEX idx_security_events_user_created ON security_events (user_id, created_at DESC, id DESC);
-- Retention purge.
CREATE INDEX idx_security_events_created_at ON security_events (created_at);

REVOKE UPDATE, DELETE, TRUNCATE ON security_events FROM app_runtime;
GRANT SELECT, INSERT ON security_events TO app_runtime;

CREATE OR REPLACE FUNCTION prevent_security_event_tampering()
RETURNS TRIGGER AS $$
BEGIN
    -- Sanctioned paths (the SECURITY DEFINER functions below) set this per transaction.
    IF current_setting('app.security_events_maintenance', true) = 'true' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- ON DELETE SET NULL from users: only user_id may change, to NULL.
    IF TG_OP = 'UPDATE'
       AND NEW.user_id IS NULL AND OLD.user_id IS NOT NULL
       AND NEW.id = OLD.id
       AND NEW.event_type = OLD.event_type
       AND NEW.ip_address IS NOT DISTINCT FROM OLD.ip_address
       AND NEW.user_agent IS NOT DISTINCT FROM OLD.user_agent
       AND NEW.metadata = OLD.metadata
       AND NEW.created_at = OLD.created_at THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'security_events are append-only (%)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_security_events_immutable
    BEFORE UPDATE OR DELETE ON security_events
    FOR EACH ROW
    EXECUTE FUNCTION prevent_security_event_tampering();

-- Retention: delete at most p_batch events older than p_days. Returns rows deleted.
CREATE OR REPLACE FUNCTION purge_security_events(p_days INTEGER, p_batch INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    deleted INTEGER;
BEGIN
    IF p_days < 30 THEN
        RAISE EXCEPTION 'security event retention must be at least 30 days (got %)', p_days;
    END IF;
    PERFORM set_config('app.security_events_maintenance', 'true', true);
    DELETE FROM security_events WHERE id IN (
        SELECT id FROM security_events
        WHERE created_at < CURRENT_TIMESTAMP - (p_days * INTERVAL '1 day')
        LIMIT p_batch
    );
    GET DIAGNOSTICS deleted = ROW_COUNT;
    PERFORM set_config('app.security_events_maintenance', 'false', true);
    RETURN deleted;
END;
$$;

-- GDPR erasure: keep the events (who/what/when stays useful for security), drop the
-- personal data (IP address, user agent) of the anonymised user.
CREATE OR REPLACE FUNCTION scrub_security_events_pii(p_user_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    scrubbed INTEGER;
BEGIN
    PERFORM set_config('app.security_events_maintenance', 'true', true);
    UPDATE security_events
    SET ip_address = NULL, user_agent = NULL
    WHERE user_id = p_user_id AND (ip_address IS NOT NULL OR user_agent IS NOT NULL);
    GET DIAGNOSTICS scrubbed = ROW_COUNT;
    PERFORM set_config('app.security_events_maintenance', 'false', true);
    RETURN scrubbed;
END;
$$;

REVOKE ALL ON FUNCTION purge_security_events(INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION scrub_security_events_pii(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_security_events(INTEGER, INTEGER) TO app_runtime;
GRANT EXECUTE ON FUNCTION scrub_security_events_pii(UUID) TO app_runtime;
