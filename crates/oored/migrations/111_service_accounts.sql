-- Service accounts (T5): users that cannot sign in and own API tokens.
ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'person'
    CHECK (kind IN ('person', 'service'));

-- The person who made a service account's token. A service account's token
-- has `created_by` = the service account, so it acts as the account.
ALTER TABLE api_tokens ADD COLUMN issued_by TEXT REFERENCES users(id);
