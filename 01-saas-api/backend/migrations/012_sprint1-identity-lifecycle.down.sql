DROP INDEX IF EXISTS idx_sessions_user_active;

ALTER TABLE sessions
  DROP COLUMN IF EXISTS last_active_at,
  DROP COLUMN IF EXISTS device_name;

ALTER TABLE users
  DROP COLUMN IF EXISTS avatar_url,
  DROP COLUMN IF EXISTS locale,
  DROP COLUMN IF EXISTS timezone;