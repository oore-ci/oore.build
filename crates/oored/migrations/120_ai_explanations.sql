-- Opt-in explanations of failed builds by a language model.
CREATE TABLE ai_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    auto_explain INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT 'anthropic',
    model TEXT NOT NULL DEFAULT 'claude-opus-5-5',
    base_url TEXT,
    api_key_encrypted TEXT,
    api_key_last4 TEXT,
    -- When auto_explain was last turned on; older failures are not explained.
    auto_explain_since INTEGER,
    updated_by TEXT,
    updated_at INTEGER
);

-- One row per explained build, also while pending or after it failed, so
-- the background task tries each build once.
CREATE TABLE build_explanations (
    build_id TEXT PRIMARY KEY NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    summary TEXT,
    cause TEXT,
    fix_steps TEXT NOT NULL DEFAULT '[]',
    category TEXT,
    confidence TEXT,
    relevant_lines TEXT NOT NULL DEFAULT '[]',
    error_code TEXT,
    error_message TEXT,
    requested_by TEXT,
    requested_at INTEGER NOT NULL,
    finished_at INTEGER
);

-- Every call to the provider, for the daily limit and token usage.
CREATE TABLE ai_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    build_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('manual', 'auto', 'test')),
    model TEXT NOT NULL,
    ok INTEGER NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX ai_calls_created_at ON ai_calls (created_at);
