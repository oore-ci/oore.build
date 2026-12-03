-- Tokens issued to MCP clients through OAuth sign-in (M7) work only on /mcp.
-- NULL means the token works everywhere, as every token did before.
ALTER TABLE api_tokens ADD COLUMN audience TEXT CHECK (audience IS NULL OR audience = 'mcp');
