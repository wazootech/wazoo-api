-- Adds a note of each Cloudflare access that we don't know to have ended.
--
-- Precondition: 2026-12-23-cloudflare-connections.sql has run. It only adds a
-- table, so it can be run again, and the code from before it ignores it.
--
-- Deploy order: before the code (preview first, then prod). Until it runs,
-- finishing a Cloudflare sign-in fails and everything else works.
--
-- Rollback: roll back the code and leave the table.

-- One row per use of a user's Cloudflare access that we don't know to have ended.
-- It has no part of the access. Deleted when the access ended, or after 30 days.
CREATE TABLE IF NOT EXISTS cloudflare_open_access (
  uid TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  start_time TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cloudflare_open_access_user ON cloudflare_open_access(user_uid);
