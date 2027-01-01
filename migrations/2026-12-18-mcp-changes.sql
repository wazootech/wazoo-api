-- Apply before enabling MCP writes. Only the token digest is stored.
CREATE TABLE IF NOT EXISTS mcp_changes (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  client_uid TEXT NOT NULL,
  world_id TEXT,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  applied_at INTEGER,
  source TEXT NOT NULL DEFAULT 'mcp'
);
CREATE INDEX IF NOT EXISTS mcp_expiry ON mcp_changes(expires_at) WHERE used_at IS NULL;
CREATE TABLE IF NOT EXISTS mcp_world_descriptions (
  world_id TEXT PRIMARY KEY NOT NULL REFERENCES worlds(world_id) ON DELETE CASCADE,
  description TEXT NOT NULL
);
