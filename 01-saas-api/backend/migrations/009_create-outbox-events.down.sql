DROP INDEX IF EXISTS idx_outbox_stale_processing;
DROP INDEX IF EXISTS idx_outbox_pending_poll;
DROP TABLE IF EXISTS outbox_events;