-- Adds the three tables of a user's own Cloudflare connection (wazoo-api#247).
--
-- Precondition: none. It only adds tables, so it can be run again, and the
-- code from before it ignores them.
--
-- Deploy order: before or after the code (preview first, then prod), but BEFORE
-- setting CLOUDFLARE_CONNECT_ENABLED to "true". Until it runs, connecting
-- answers 503 CLOUDFLARE_NOT_AVAILABLE and everything else works.
--
-- Rollback: roll back the code and leave the tables. Deleting a user still
-- deletes their rows. Don't drop cloudflare_resources while it has rows: it has
-- the names of what we created in users' Cloudflare accounts.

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
  create_time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- What we created in each Cloudflare account that a user connected. A row stays
-- when they change accounts, so that we know our own database when they return.
CREATE TABLE IF NOT EXISTS cloudflare_resources (
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  -- The connection's ID in worlds-api, which keeps the keys.
  connection_id TEXT NOT NULL,
  -- The name of the database and the index.
  resource_name TEXT NOT NULL,
  database_id TEXT,
  -- When we asked for the database. An older one with its name isn't ours.
  database_request_time TEXT,
  has_index INTEGER NOT NULL DEFAULT 0,
  -- A JSON list. A replaced key gets a new Worker before the old one goes.
  worker_names TEXT NOT NULL DEFAULT '[]',
  -- Where the newest Worker answers.
  address TEXT,
  PRIMARY KEY (user_uid, account_id)
);
