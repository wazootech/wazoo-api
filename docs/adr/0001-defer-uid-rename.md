# ADR 0001: Keep `uid` outside world IDs

- **Status:** Accepted: deferred on 2026-10-12, no rename planned
- **Source:** [wazoo-api#107](https://github.com/wazootech/wazoo-api/issues/107)

## Context

World IDs moved to `w_<ULID>` and are done. The same project could also have
renamed `uid` and `user_uid` to `<entity>_id` everywhere else: users, tokens,
usage events, audit events, deletion requests and the public fields that show
them.

## Decision

Leave those names alone. World IDs never depended on the rename.

The rename would break the public API (`uid` becomes `id`) and need a migration
of production data. New tables keep using `uid` and `user_uid`, so the schema
stays consistent.

## Where the names are used

Search for them when you need the list, because it grows:

```sh
git grep -nwE "uid|user_uid"
```

- **This repository:** [`schema.sql`](../../schema.sql), the routes that read
  it, the OpenAPI snapshot and the generated client.
- **`worlds-api`:** the `api_keys` table.
- **`wazoo-console`:** the account, token and export screens.

## If someone revives it

1. Write a production migration plan first. A clean reset is not an option:
   production was last migrated in place, on 2026-10-10.
1. Change this repository.
1. Regenerate the client in `clients/typescript` and publish it.
1. Change the console and CLI.

Start new pull requests. The old branches conflict heavily, and their pull
requests are closed. [#64](https://github.com/wazootech/wazoo-api/pull/64) is
the one for this repository, useful only for reference.
