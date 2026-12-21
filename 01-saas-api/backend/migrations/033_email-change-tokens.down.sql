DELETE FROM auth_tokens WHERE type = 'EMAIL_CHANGE';
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_new_email_only_for_change;
ALTER TABLE auth_tokens DROP COLUMN IF EXISTS new_email;
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_type_check;
ALTER TABLE auth_tokens
    ADD CONSTRAINT auth_tokens_type_check
    CHECK (type IN ('EMAIL_VERIFICATION', 'PASSWORD_RESET'));
