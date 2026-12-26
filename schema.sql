PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT,
  state TEXT NOT NULL DEFAULT 'active',
  age_confirmed_at TEXT,
  country TEXT,
  country_given_at TEXT,
  plan TEXT NOT NULL DEFAULT 'free',
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_stripe_customer ON users(stripe_customer_id);

-- Stripe events already applied, so redelivery is a no-op.
CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS worlds (
  world_id TEXT NOT NULL PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT 'auto',
  state TEXT NOT NULL DEFAULT 'active',
  billing_provider TEXT NOT NULL DEFAULT 'STRIPE',
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  billing_state TEXT NOT NULL DEFAULT 'BETA_FREE',
  delete_time TEXT,
  expire_time TEXT,
  purge_status TEXT NOT NULL DEFAULT 'none',
  -- 'WAZOO' or 'CLOUDFLARE'; NULL when worlds-api did not say: stored with us.
  storage_location TEXT,
  -- worlds-api's ID of the database that has the world. NULL when unknown, and
  -- never changed once known. Users don't see it.
  storage_id TEXT,
  -- 1 when an admin suspended the world. Its owner can't end that.
  suspended_by_platform INTEGER NOT NULL DEFAULT 0,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  update_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS platform_api_tokens (
  uid TEXT PRIMARY KEY,
  user_uid TEXT REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'USER',
  scope TEXT NOT NULL DEFAULT 'users.read worlds.read usage.read billing.read',
  last_used_at TEXT,
  expires_at TEXT,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (kind IN ('USER', 'ADMIN')),
  CHECK (kind != 'ADMIN' OR (user_uid IS NULL AND instr(scope, 'admin') > 0))
);

CREATE TABLE IF NOT EXISTS usage_events (
  uid TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  world_id TEXT REFERENCES worlds(world_id) ON DELETE SET NULL,
  metric TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit TEXT NOT NULL DEFAULT 'count',
  provider_cost_microcents INTEGER,
  wazoo_markup_microcents INTEGER NOT NULL DEFAULT 0,
  estimated_cost_microcents INTEGER,
  billing_source TEXT NOT NULL DEFAULT 'BETA_FREE',
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS world_limits (
  world_id TEXT NOT NULL REFERENCES worlds(world_id) ON DELETE CASCADE,
  metric TEXT NOT NULL,
  limit_quantity INTEGER NOT NULL,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  update_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (world_id, metric)
);

CREATE TABLE IF NOT EXISTS admin_audit_events (
  uid TEXT PRIMARY KEY,
  actor_token_uid TEXT,
  action TEXT NOT NULL,
  target_resource_name TEXT NOT NULL,
  outcome TEXT NOT NULL,
  error_code TEXT,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_worlds_user ON worlds(user_uid);
CREATE INDEX IF NOT EXISTS idx_usage_world_time ON usage_events(world_id, create_time);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- One row per pending account-deletion request. The confirmation token is
-- stored hashed (never plaintext) and short-lived; DELETE /v1/users/me
-- consumes it to complete the two-step erasure flow. User erasure is a hard
-- delete: FK cascades remove the user's worlds mirror rows, platform tokens,
-- and usage events, while worlds-api's namespace delete marks the underlying
-- per-world databases for the purge sweep.
CREATE TABLE IF NOT EXISTS deletion_requests (
  uid TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS rate_limit_entries (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 1,
  reset_at_ms INTEGER NOT NULL
);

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

-- One row per started Cloudflare sign-in. It has no Cloudflare token or code.
-- code_verifier is useless without the code and our client secret.
CREATE TABLE IF NOT EXISTS cloudflare_sign_ins (
  state_hash TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_uid TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  account_id TEXT,
  replace_key INTEGER NOT NULL DEFAULT 0,
  expire_time TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloudflare_sign_ins_user ON cloudflare_sign_ins(user_uid);

-- One row per use of a user's Cloudflare access that we don't know to have ended.
-- It has no part of the access. Deleted when the access ended, or after 30 days.
CREATE TABLE IF NOT EXISTS cloudflare_open_access (
  uid TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  start_time TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloudflare_open_access_user ON cloudflare_open_access(user_uid);

-- One row per user who connected, also after disconnecting.
CREATE TABLE IF NOT EXISTS cloudflare_connections (
  user_uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  -- The Cloudflare account that is used now, or was used last.
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  -- Why the last setup or update failed.
  problem TEXT,
  -- The running setup. After setup_expire_time it counts as interrupted.
  setup_id TEXT,
  setup_expire_time TEXT,
  connect_time TEXT,
  disconnect_time TEXT,
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- A JSON list of the copies that the last sign-in found instead of the database.
  database_copies TEXT NOT NULL DEFAULT '[]'
);

-- What we created in each Cloudflare account that a user connected. A row stays
-- when they change accounts, so that we know our own database when they return.
CREATE TABLE IF NOT EXISTS cloudflare_resources (
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  -- The connection's ID in worlds-api, which keeps the keys.
  connection_id TEXT NOT NULL,
  -- The name of the index, and how each database's name starts.
  resource_name TEXT NOT NULL,
  database_id TEXT,
  -- Not used any more.
  database_request_time TEXT,
  has_index INTEGER NOT NULL DEFAULT 0,
  -- A JSON list. A replaced key gets a new Worker before the old one goes.
  worker_names TEXT NOT NULL DEFAULT '[]',
  -- Where the newest Worker answers.
  address TEXT,
  -- Random, and saved before we ask for the database.
  database_name TEXT,
  -- The database that had the worlds, as JSON. Null once the connection works.
  lost_database TEXT,
  -- A JSON list of databases that never had a world.
  unused_databases TEXT NOT NULL DEFAULT '[]',
  -- When a sign-in last looked for the databases. Null from its start until then.
  database_look_time TEXT,
  -- The database that the Worker surely uses. Null while we are not sure.
  worker_database_id TEXT,
  PRIMARY KEY (user_uid, account_id)
);
