DROP INDEX IF EXISTS idx_outbox_pending_audit_intents;
DROP TRIGGER IF EXISTS trg_audit_logs_assign_seq ON audit_logs;
DROP FUNCTION IF EXISTS audit_logs_assign_seq();
