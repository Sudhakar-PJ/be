-- Migration 030: shorter retention for failed sign-ins on unknown emails.
--
-- These rows have no user (user_id NULL) and can be created by anyone, so a distributed
-- credential-stuffing run could otherwise fill security_events for the full 365 days.
-- The app also writes at most one per email fingerprint per window (Redis), and this
-- function lets the retention job drop them much sooner than account events.
--
-- Scoped tightly: only auth.login_failed rows with reason 'unknown_email'. Rows whose
-- user_id became NULL because the account was deleted are account history and keep the
-- normal retention.

CREATE INDEX idx_security_events_unknown_email_created
    ON security_events (created_at)
    WHERE user_id IS NULL AND event_type = 'auth.login_failed';

CREATE OR REPLACE FUNCTION purge_unknown_email_login_failures(p_days INTEGER, p_batch INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    deleted INTEGER;
BEGIN
    IF p_days < 1 THEN
        RAISE EXCEPTION 'retention must be at least 1 day (got %)', p_days;
    END IF;
    PERFORM set_config('app.security_events_maintenance', 'true', true);
    DELETE FROM security_events WHERE id IN (
        SELECT id FROM security_events
        WHERE user_id IS NULL
          AND event_type = 'auth.login_failed'
          AND metadata->>'reason' = 'unknown_email'
          AND created_at < CURRENT_TIMESTAMP - (p_days * INTERVAL '1 day')
        LIMIT p_batch
    );
    GET DIAGNOSTICS deleted = ROW_COUNT;
    PERFORM set_config('app.security_events_maintenance', 'false', true);
    RETURN deleted;
END;
$$;

REVOKE ALL ON FUNCTION purge_unknown_email_login_failures(INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_unknown_email_login_failures(INTEGER, INTEGER) TO app_runtime;
