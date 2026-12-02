-- OAuth sign-in to the MCP server for hosted chat clients (M7). A client
-- sends the person to `/oauth/authorize`; the daemon stores the request here
-- and sends the browser to the consent page in the web app. A signed-in
-- person approves or denies it there. On approval the daemon makes a
-- single-use authorization code, which the client trades at `/oauth/token`
-- for an API token of the approver's.
--
-- The request id in the consent page link and the authorization code are
-- stored hashed. The API token is made only when the code is redeemed, so
-- no usable secret sits in this table.
CREATE TABLE mcp_oauth_requests (
    id TEXT PRIMARY KEY NOT NULL,
    -- SHA-256 of the id in the consent page link.
    request_hash TEXT NOT NULL UNIQUE,
    -- The client's Client ID Metadata Document URL, and what it said.
    client_id TEXT NOT NULL,
    client_name TEXT NOT NULL,
    client_uri TEXT,
    logo_uri TEXT,
    redirect_uri TEXT NOT NULL,
    state TEXT,
    -- PKCE S256 challenge, base64url without padding.
    code_challenge TEXT NOT NULL,
    -- The MCP server URL the token is for (RFC 8707).
    resource TEXT NOT NULL,
    -- Abilities the client asked for in `scope`, JSON list. Only preselects
    -- boxes on the consent page; the person decides.
    requested_abilities TEXT,
    requester_ip TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    -- pending, approved, denied or consumed. Expiry is read from expires_at
    -- and code_expires_at.
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at INTEGER,
    -- What the approver chose for the token.
    token_role TEXT,
    token_abilities TEXT,
    token_project_ids TEXT,
    token_expires_at INTEGER,
    -- "Ask a person first" abilities (T7), a JSON list or NULL for none.
    token_approval_abilities TEXT,
    -- SHA-256 of the authorization code, set on approval.
    code_hash TEXT UNIQUE,
    code_expires_at INTEGER,
    -- The API token made when the code was redeemed.
    api_token_id TEXT,
    consumed_at INTEGER
);
CREATE INDEX idx_mcp_oauth_requests_created_at ON mcp_oauth_requests(created_at);
