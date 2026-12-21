-- Migration 033: emailed tokens for changing a user's email address.
--
-- The link goes to the NEW address, so following it proves the user owns it; the token
-- row carries that address until then. Anonymizing an account deletes its auth_tokens.

ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_type_check;
ALTER TABLE auth_tokens
    ADD CONSTRAINT auth_tokens_type_check
    CHECK (type IN ('EMAIL_VERIFICATION', 'PASSWORD_RESET', 'EMAIL_CHANGE'));

ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS new_email VARCHAR(255);

ALTER TABLE auth_tokens
    ADD CONSTRAINT auth_tokens_new_email_only_for_change
    CHECK ((type = 'EMAIL_CHANGE') = (new_email IS NOT NULL));
