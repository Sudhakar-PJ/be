-- Migration 022: GDPR PII scrub across tenant-scoped tables.
--
-- Anonymizing a user scrubs the users row, but copies of the email/name also live in
-- tenant-scoped, FORCE-RLS tables (outbox payloads, task activity metadata, webhook
-- delivery logs, invitations). This function walks every tenant, sets the RLS tenant
-- context for each (transaction-local), and removes those copies.
--
-- SECURITY INVOKER on purpose: it runs as app_runtime and obeys RLS by setting the
-- tenant context itself, so it does not depend on the migration owner bypassing RLS
-- (FORCE RLS applies to table owners too).
--
-- Not touched: audit_logs. They are append-only and hash-chained (migration 005/008);
-- they reference the user by id, and the users row itself is scrubbed.

CREATE OR REPLACE FUNCTION gdpr_scrub_user_pii(p_user_id UUID, p_email TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_needle   TEXT := to_jsonb(p_email)::text;          -- JSON-quoted, escaped email
    v_redacted TEXT := to_jsonb('[redacted]'::text)::text;
    v_tenant   RECORD;
BEGIN
    IF p_email IS NULL OR length(p_email) = 0 THEN
        RETURN;
    END IF;

    -- Global (non-RLS) table: drop the user's own job payload fields outright, and
    -- discard any still-pending one-time-token emails for this user.
    DELETE FROM outbox_events
    WHERE status IN ('PENDING', 'PROCESSING', 'FAILED')
      AND event_type IN ('job.email_verification', 'job.password_reset', 'job.welcome_email')
      AND payload->>'userId' = p_user_id::text;

    UPDATE outbox_events
    SET payload = payload - 'email' - 'name' - 'tokenEnvelope'
    WHERE payload->>'userId' = p_user_id::text;

    -- Any remaining copy of the email anywhere in an outbox payload (e.g. assigneeEmail,
    -- mentionedUsers[].email). outbox_events has no RLS, so no tenant context needed.
    UPDATE outbox_events
    SET payload = replace(payload::text, v_needle, v_redacted)::jsonb
    WHERE strpos(payload::text, v_needle) > 0;

    -- Tenant-scoped (FORCE RLS) tables: visit each tenant with its context set.
    FOR v_tenant IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.current_tenant', v_tenant.id::text, true);
        PERFORM set_config('app.current_user', '', true);
        PERFORM set_config('app.current_tenant_role', '', true);

        UPDATE task_activities
        SET metadata = replace(metadata::text, v_needle, v_redacted)::jsonb
        WHERE tenant_id = v_tenant.id
          AND strpos(metadata::text, v_needle) > 0;

        UPDATE webhook_deliveries
        SET payload = replace(payload::text, v_needle, v_redacted)::jsonb
        WHERE tenant_id = v_tenant.id
          AND strpos(payload::text, v_needle) > 0;

        DELETE FROM tenant_invitations
        WHERE tenant_id = v_tenant.id
          AND LOWER(email) = LOWER(p_email);
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION gdpr_scrub_user_pii(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gdpr_scrub_user_pii(UUID, TEXT) TO app_runtime;
