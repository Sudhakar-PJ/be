ALTER TABLE tenants
  DROP COLUMN IF EXISTS allowed_sso_domains,
  DROP COLUMN IF EXISTS sso_required;

DROP INDEX IF EXISTS idx_user_identities_user;
DROP TABLE IF EXISTS user_identities;