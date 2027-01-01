# Migrations

Hand-applied D1 migrations, run with `wrangler d1 execute` against the target
database (the `wazoo-api-preview` database first, then prod). There is no migration runner; each file is
idempotent-safe to re-run and states its own preconditions.

For the active server-minted world identity contract and rollout sequence, see
[wazoo-api#63](https://github.com/wazootech/wazoo-api/issues/63) and
[wazootech/workspace#144](https://github.com/wazootech/workspace/issues/144).
The 2026-09-25 migration below is historical; it promotes a user-selected slug
and does not produce the current `w_<UUIDv4>` world ID. Do not treat it as a
step in the current cutover.

## 2026-09-25-world-id-canonical.sql

Makes `world_id` the canonical data-plane identifier (`w_<uuid>`) and moves the
friendly user-chosen id into `slug`, matching `wazoo-api#54` (canonical-only
routing) and `wazoo-api#58` (worlds table transition).

**Run this before deploying the code that ships with it.** The new code reads
`world_id` as canonical, so a deploy without the migration would pass a slug to
the data plane and 404 every world-scoped call.

The migration does **not** drop `worlds_api_uid`. It is kept as a vestigial,
reversible copy of the promotion source:

- SQLite performs `ON DELETE CASCADE` actions when a parent table is dropped,
  even under `PRAGMA defer_foreign_keys`. The textbook table rebuild (which is
  the only way to drop a column referenced by the table's `UNIQUE` constraint)
  silently deleted `world_limits` rows and nulled `usage_events.world_uid` in a
  local rehearsal — live billing data. Rehearsed and rejected.
- Keeping the column makes rollback a one-liner:
  `UPDATE worlds SET world_id = slug;`

Dropping it later is tracked separately and needs a rebuild that runs with
foreign keys disabled, which D1 does not currently expose.

### Verified

Rehearsed against the pre-migration schema with child rows present
(1 `usage_events` row, 1 `world_limits` row): both preserved, zero rows nulled,
zero `PRAGMA foreign_key_check` violations, and a world with a NULL
`worlds_api_uid` keeps its existing `world_id` while gaining a matching `slug`.

## 2026-09-29-world-id-global-unique.sql

Adds a global unique index on `worlds.world_id` so duplicate Worlds API IDs
produce HTTP 409 even if the existing row belongs to another user. Before
applying, verify the target has no duplicate IDs; do not repair or rewrite rows
as part of this migration:

```sql
SELECT world_id, COUNT(*) FROM worlds GROUP BY world_id HAVING COUNT(*) > 1;
```

## 2026-10-27-user-plan.sql

Adds `users.plan` (`free` by default). The plan sets the user's daily D1
row-write budget in worlds-api: applied when a world is created and by
`PUT /v1/admin/users/{userUid}/plan`.

**Run this before deploying the code that ships with it** (the preview
database first, then prod). Until it runs, plan lookups fall back to `free` and setting a plan
fails. SQLite has no `ADD COLUMN IF NOT EXISTS`: a "duplicate column name:
plan" error means it is already applied. Existing users become `free`.

## 2026-10-28-user-billing.sql

Adds `users.stripe_customer_id` and `users.stripe_subscription_id`, an index on
the customer id, and a `stripe_events` table of already-applied Stripe events.
The Pro plan follows the user's subscription.

**Run this before deploying the code that ships with it** (the preview
database first, then prod), after `2026-10-27-user-plan.sql`. SQLite has no `ADD COLUMN IF NOT
EXISTS`: a "duplicate column name" error means that statement is already
applied, so run the remaining statements one by one.

## 2026-12-22-user-country.sql

Adds `users.country` (ISO 3166-1 alpha-2) and `users.country_given_at`, set when
an account is created.

**Run this before deploying the code that ships with it** (the preview database
first, then prod). Until it runs, new accounts fail with a 500; existing users
can still sign in. A "duplicate column name" error means that statement is
already applied. Existing users keep `NULL` and are never asked.

## Connecting your own Cloudflare (removed)

Connecting a Cloudflare account was removed on 2027-01-01
([worlds-api#331](https://github.com/wazootech/worlds-api/issues/331#issuecomment-8240867725)).
The `cloudflare_*` tables and `worlds.storage_location` and `worlds.storage_id` are
left in existing databases, unused, and `schema.sql` no longer creates them. Deleting
a user still deletes their rows. Skip the `cloudflare-*` and `world-storage-location`
files below on a new database.

## 2026-12-23-cloudflare-connections.sql

Adds `cloudflare_sign_ins`, `cloudflare_connections` and `cloudflare_resources`,
for users who connect their own Cloudflare account.

**Run this before setting `CLOUDFLARE_CONNECT_ENABLED` to `true`** (the preview
database first, then prod). Without the tables, connecting answers 503 and
everything else works, so the code can be deployed before or after:

```sh
pnpm exec wrangler d1 execute wazoo-api-preview --remote --file migrations/2026-12-23-cloudflare-connections.sql
pnpm exec wrangler d1 execute wazoo-api --remote --file migrations/2026-12-23-cloudflare-connections.sql
```

It only adds tables, so running it again changes nothing, and older code ignores
them. To roll back, roll back the code and leave the tables: they hold the names
of what we created in users' Cloudflare accounts.

## 2026-12-23-world-storage-location.sql

Adds `worlds.storage_location`, where a world's data is stored (`WAZOO` or `CLOUDFLARE`),
as worlds-api says when it creates the world. Also adds `worlds.storage_id`, its ID
of the database that has the world, which users don't see.

**Run this before deploying the code that ships with it** (the preview database
first, then prod). Until it runs, creating and restoring worlds fails with a 500.
A "duplicate column name" error means that statement is already applied. Existing
worlds keep `NULL` and count as stored with us.

## 2026-12-23-platform-suspension.sql

Adds `worlds.suspended_by_platform`, which is 1 when an admin suspended a world.

**Run this before deploying the code that ships with it** (the preview database
first, then prod). Until it runs, changing and restoring worlds fails with a 500.
A "duplicate column name" error means it is already applied.

## 2026-12-23-cloudflare-open-access.sql

Adds `cloudflare_open_access`, a note of each use of a user's Cloudflare access
that we don't know to have ended. The connection's status reads it.

**Run this before deploying the code that ships with it** (the preview database
first, then prod). Until it runs, finishing a Cloudflare sign-in fails with a
500 before the sign-in is used up, and everything else works. Running it again changes nothing.

## 2026-12-23-cloudflare-database-names.sql

Adds five columns to `cloudflare_resources`: the name of the database, the one
that was lost, unused ones, when Wazoo last looked for them, and the one that the
Worker uses. Adds one to `cloudflare_connections`: copies that a sign-in found.

**Run this before deploying the code that ships with it** (the preview database
first, then prod), and before anybody connects. Until it runs, connecting fails
with a 500 and everything else works. A "duplicate column name" error means that
this column is already there: run the statements after it.
