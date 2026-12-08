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
    updated_by TEXT,
    updated_at INTEGER
);

CREATE TABLE build_explanations (
    build_id TEXT PRIMARY KEY NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    summary TEXT NOT NULL,
    cause TEXT NOT NULL,
    fix_steps TEXT NOT NULL,
    confidence TEXT NOT NULL,
    relevant_lines TEXT NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    created_by TEXT,
    created_at INTEGER NOT NULL
);

-- Builds the background task already tried to explain, so a failing
-- provider is not called again for the same build.
CREATE TABLE build_explanation_attempts (
    build_id TEXT PRIMARY KEY NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
    attempted_at INTEGER NOT NULL,
    error TEXT
);
