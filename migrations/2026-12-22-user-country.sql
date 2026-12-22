-- Adds the country a new user chose (ISO 3166-1 alpha-2) and when they gave it.
--
-- Precondition: none. Run once per database (preview first, then prod). SQLite
-- has no ADD COLUMN IF NOT EXISTS: a "duplicate column name" error means that
-- statement was already applied; run the other one by itself. Existing users
-- keep NULL and are never asked.
--
-- Deploy order: run this BEFORE deploying the code that writes these columns.
-- Until it runs, creating an account fails with 500. Existing users can still
-- sign in, and account export shows a null country.
ALTER TABLE users ADD COLUMN country TEXT;
ALTER TABLE users ADD COLUMN country_given_at TEXT;
