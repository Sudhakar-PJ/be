-- Migration 023: persist how a session was authenticated.
--
-- Access tokens are re-minted on every refresh. Before this, refresh had no record of
-- HOW the user logged in, so it silently downgraded:
--   * OIDC sessions became "password" sessions after ~15 min (SSO-required tenants
--     then locked the user out), and
--   * there was no way to know whether the session had passed MFA.
--
-- auth_method       how the session family was established ('password' | 'oidc')
-- mfa_verified      whether the family passed an MFA challenge at login
-- authenticated_at  when the user last actively authenticated (re-auth freshness);
--                   rotations inherit it, so refresh never makes a session "fresh".

ALTER TABLE sessions
    ADD COLUMN auth_method VARCHAR(16) NOT NULL DEFAULT 'password'
        CHECK (auth_method IN ('password', 'oidc')),
    ADD COLUMN mfa_verified BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN authenticated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
