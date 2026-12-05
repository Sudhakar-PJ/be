ALTER TABLE tenants
    DROP COLUMN IF EXISTS enforce_2fa;

DROP INDEX IF EXISTS idx_user_backup_codes_lookup;
DROP TABLE IF EXISTS user_backup_codes;
DROP TABLE IF EXISTS user_mfa_settings;