-- "Ask a person first" (T7): abilities whose calls wait for a person to
-- approve them. A JSON list, a subset of `abilities`. NULL means none.
ALTER TABLE api_tokens ADD COLUMN approval_abilities TEXT;
-- The same list chosen when approving a sign-in from another device, given
-- to the token the device gets.
ALTER TABLE device_login_requests ADD COLUMN token_approval_abilities TEXT;

-- A call an API token made that waits for a person. On approval it runs
-- once, as the token, and its answer is kept here.
CREATE TABLE approval_requests (
    id TEXT PRIMARY KEY NOT NULL,
    token_id TEXT NOT NULL,
    token_name TEXT NOT NULL,
    -- The person who owns the token.
    requested_by TEXT NOT NULL,
    -- The ability that was gated: build, release_operate, release_manage
    -- or manage.
    ability TEXT NOT NULL,
    -- What a person needs to approve it, as JSON (see approval_requests.rs).
    gate_json TEXT NOT NULL,
    -- The app the call acts on, when known.
    project_id TEXT,
    summary TEXT NOT NULL,
    method TEXT NOT NULL,
    -- Path and query.
    path TEXT NOT NULL,
    content_type TEXT,
    body BLOB,
    body_hash TEXT NOT NULL,
    idempotency_key TEXT,
    -- pending, running, approved, failed, denied or expired.
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decided_at INTEGER,
    result_status INTEGER,
    result_content_type TEXT,
    result_body BLOB,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX idx_approval_requests_status ON approval_requests(status, created_at);
CREATE INDEX idx_approval_requests_token ON approval_requests(token_id, created_at);
CREATE INDEX idx_approval_requests_project ON approval_requests(project_id);
