-- 1. Create dedicated non-superuser runtime role with NOBYPASSRLS
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
        CREATE ROLE app_runtime
            WITH LOGIN
            PASSWORD 'CHANGE_ME_LOCAL_RUNTIME_PASSWORD'
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOREPLICATION
            NOBYPASSRLS;
    ELSE
        ALTER ROLE app_runtime
            WITH LOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOREPLICATION
            NOBYPASSRLS;
    END IF;
END
$$;

-- 2. Grant least-privilege DML permissions on existing and future objects
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;

-- 3. Narrow SECURITY DEFINER airlock for pre-tenant PAT resolution
CREATE OR REPLACE FUNCTION resolve_pat_by_hash(p_token_hash VARCHAR(64))
RETURNS TABLE (
    id UUID,
    tenant_id UUID,
    user_id UUID,
    scopes TEXT[],
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    email VARCHAR(255),
    tenant_role VARCHAR(20)
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT
        p.id,
        p.tenant_id,
        p.user_id,
        p.scopes,
        p.expires_at,
        p.revoked_at,
        u.email,
        tm.role AS tenant_role
    FROM personal_access_tokens p
    JOIN users u ON u.id = p.user_id
    LEFT JOIN tenant_members tm
        ON tm.tenant_id = p.tenant_id
       AND tm.user_id = p.user_id
    WHERE p.token_hash = p_token_hash
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_pat_by_hash(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_pat_by_hash(VARCHAR) TO app_runtime;