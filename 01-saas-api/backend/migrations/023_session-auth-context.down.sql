ALTER TABLE sessions
    DROP COLUMN IF EXISTS authenticated_at,
    DROP COLUMN IF EXISTS mfa_verified,
    DROP COLUMN IF EXISTS auth_method;
