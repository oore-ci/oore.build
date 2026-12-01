-- Sign in from another device (T6): `oore login` asks for a code, a
-- signed-in person approves it in the web app, and the CLI receives an API
-- token. The device code is stored hashed. The token is made when the CLI
-- first polls after approval, so its plaintext is never stored.
CREATE TABLE device_login_requests (
    id TEXT PRIMARY KEY NOT NULL,
    -- SHA-256 of the device code the CLI polls with.
    device_code_hash TEXT NOT NULL UNIQUE,
    -- Eight characters, stored without the dash, upper case.
    user_code TEXT NOT NULL UNIQUE,
    client_name TEXT NOT NULL,
    requester_ip TEXT,
    requester_user_agent TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    interval_secs INTEGER NOT NULL,
    -- Unix milliseconds of the last poll, to answer slow_down.
    last_polled_at_ms INTEGER,
    -- pending, approved, denied or consumed. Expiry is read from expires_at.
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at INTEGER,
    -- What the approver chose for the token.
    token_role TEXT,
    token_abilities TEXT,
    token_project_ids TEXT,
    token_expires_at INTEGER,
    -- The API token made when the CLI picked it up.
    api_token_id TEXT,
    consumed_at INTEGER
);
CREATE INDEX idx_device_login_requests_created_at ON device_login_requests(created_at);
