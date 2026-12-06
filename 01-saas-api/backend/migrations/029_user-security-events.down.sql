DROP FUNCTION IF EXISTS scrub_security_events_pii(UUID);
DROP FUNCTION IF EXISTS purge_security_events(INTEGER, INTEGER);
DROP TABLE IF EXISTS security_events;
DROP FUNCTION IF EXISTS prevent_security_event_tampering();
