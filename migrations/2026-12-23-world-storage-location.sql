-- Adds where a world's data is stored: 'WAZOO' or 'CLOUDFLARE', as worlds-api
-- says when it creates the world. Also adds storage_id, its ID of the database
-- that has the world, which users don't see.
--
-- Precondition: none. Run once per database (preview first, then prod). SQLite
-- has no ADD COLUMN IF NOT EXISTS: a "duplicate column name" error means it was
-- already applied. Existing worlds keep NULL and count as stored with us.
--
-- Deploy order: run this BEFORE deploying the code that ships with it. Until it
-- runs, creating and restoring worlds and reading their billing fail with 500.
ALTER TABLE worlds ADD COLUMN storage_location TEXT;
ALTER TABLE worlds ADD COLUMN storage_id TEXT;
