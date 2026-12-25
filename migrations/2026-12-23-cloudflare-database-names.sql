-- Adds the name of each database in a user's Cloudflare account, and which one
-- was lost, so that a restored database is found under any name.
--
-- Precondition: 2026-12-23-cloudflare-connections.sql has run, and nobody has
-- connected yet: the database of an existing row would not be recognized. Run
-- once per database (preview first, then prod). A "duplicate column name" error
-- means that this statement was already applied: run the ones after it.
--
-- Deploy order: before the code. Until it runs, connecting fails with a 500, and
-- everything else works. The code from before it ignores the columns.
--
-- Rollback: roll back the code and leave the columns.

-- Random, and saved before we ask for the database.
ALTER TABLE cloudflare_resources ADD COLUMN database_name TEXT;
-- The database that had the worlds, as JSON. Null while they are not lost.
ALTER TABLE cloudflare_resources ADD COLUMN lost_database TEXT;
-- A JSON list of databases that never had a world.
ALTER TABLE cloudflare_resources ADD COLUMN unused_databases TEXT NOT NULL DEFAULT '[]';
-- When we last looked for the databases, with the user's access.
ALTER TABLE cloudflare_resources ADD COLUMN database_look_time TEXT;
-- The database that the Worker surely uses. Null while we are not sure.
ALTER TABLE cloudflare_resources ADD COLUMN worker_database_id TEXT;
-- A JSON list of the copies that the last sign-in found instead of the database.
ALTER TABLE cloudflare_connections ADD COLUMN database_copies TEXT NOT NULL DEFAULT '[]';
