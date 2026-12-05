DROP FUNCTION IF EXISTS resolve_invitation_by_hash(VARCHAR);
DROP TABLE IF EXISTS tenant_invitations;

ALTER TABLE tenants
  DROP COLUMN IF EXISTS deleted_at,
  DROP COLUMN IF EXISTS avatar_url;