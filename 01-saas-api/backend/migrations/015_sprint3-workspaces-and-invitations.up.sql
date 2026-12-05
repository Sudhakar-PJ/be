

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS avatar_url VARCHAR(500),
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE TABLE tenant_invitations (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('ADMIN', 'MEMBER', 'VIEWER')),
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX idx_tenant_invitations_pending_email
    ON tenant_invitations (tenant_id, LOWER(email))
    WHERE status = 'PENDING';

CREATE INDEX idx_tenant_invitations_tenant_status
    ON tenant_invitations (tenant_id, status, created_at DESC);

ALTER TABLE tenant_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_invitations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON tenant_invitations
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::UUID);

-- Narrow SECURITY DEFINER lookup for public token preview & acceptance
CREATE OR REPLACE FUNCTION resolve_invitation_by_hash(p_token_hash VARCHAR(64))
RETURNS TABLE (
    id UUID,
    tenant_id UUID,
    tenant_name VARCHAR(100),
    email VARCHAR(255),
    role VARCHAR(20),
    status VARCHAR(20),
    expires_at TIMESTAMPTZ,
    inviter_name VARCHAR(100)
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT
        ti.id,
        ti.tenant_id,
        t.name AS tenant_name,
        ti.email,
        ti.role,
        ti.status,
        ti.expires_at,
        u.full_name AS inviter_name
    FROM tenant_invitations ti
    JOIN tenants t ON t.id = ti.tenant_id
    LEFT JOIN users u ON u.id = ti.invited_by
    WHERE ti.token_hash = p_token_hash
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_invitation_by_hash(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_invitation_by_hash(VARCHAR) TO app_runtime;