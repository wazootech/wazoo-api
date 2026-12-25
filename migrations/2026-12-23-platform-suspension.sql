-- Adds whether the platform suspended a world, and not its owner.
--
-- Precondition: none. Run once per database (preview first, then prod). SQLite
-- has no ADD COLUMN IF NOT EXISTS: a "duplicate column name" error means it was
-- already applied. Worlds that are suspended now count as suspended by their
-- owner; suspend them again with an admin token if the platform did it.
--
-- Deploy order: run this BEFORE deploying the code that ships with it. Until it
-- runs, changing and restoring worlds fail with 500.
ALTER TABLE worlds ADD COLUMN suspended_by_platform INTEGER NOT NULL DEFAULT 0;
