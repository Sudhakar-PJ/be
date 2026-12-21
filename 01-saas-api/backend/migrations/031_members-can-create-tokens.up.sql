-- Migration 031: owners can stop MEMBERs from creating access tokens.
--
-- On by default (today's behaviour). Checked when a token is created; tokens that already
-- exist keep working, since a token can never do more than its maker.

ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS members_can_create_tokens BOOLEAN NOT NULL DEFAULT TRUE;
