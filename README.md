# Wazoo Platform API

Control-plane API for Wazoo. This repo owns the `api.wazoo.dev` Cloudflare Worker and the optional Docker image used by VPS compositions.

## Responsibility

- Users and platform API tokens.
- World metadata and lifecycle control.
- Per-world usage, limits, and billing records.
- Proxying world data-plane API-key creation to `worlds-api`.
- Deployment config for this one service: `wrangler.toml`, `Dockerfile`, `docker-compose.yml`, and CI.

`worlds-api` owns data storage/query/import/export/search. This service passes `namespace = user.uid` when calling `worlds-api`; namespaces are an internal data-plane grouping, not a first-class platform resource.

## Routes

- Users: `GET /v1/users/me`
- Worlds: `/v1/worlds`, `/v1/worlds/:worldId`
- World API keys: `/v1/worlds/:worldId/auth/tokens`
- Usage: `/v1/worlds/:worldId/usage` (asks `worlds-api` for its counts on each call)
- Limits: `/v1/worlds/:worldId/limits`
- Billing stubs: `/v1/worlds/:worldId/billing`, `/v1/worlds/:worldId/billing/openPortal`, `/v1/stripe/webhook`

## MCP tools

Use a user token with `worlds.read` at `/mcp`. Default platform tokens also
include `worlds.write`, which adds the create, update and confirm tools. Give
read-only clients only `worlds.read`.

The two delete tools are opt-in. They also need `worlds.delete`, which no token
has by default. To grant it, create a token that names it, using a token with
`users.write` and `worlds.write`, such as a console session:

```sh
curl -X POST https://api.wazoo.dev/v1/auth/api-tokens \
  -H "Authorization: Bearer $WAZOO_TOKEN" -H "Content-Type: application/json" \
  -d '{"tokenName":"mcp-delete","scope":"worlds.read worlds.write worlds.delete"}'
```

A client with that token can preview and confirm a deletion on its own. The
scope covers only the MCP tools: `worlds.write` still allows deletion over REST.

1. Call a tool below to preview the change.
1. Check the target, added facts, and removed facts. Fix any SHACL violations.
1. Call `wazoo_confirm` with only the returned `token`.

Each token works once for five minutes. Use the same platform credential.
If the world changed, prepare again. If you lose a response, read the world
before trying again. A failed confirmation also consumes the token.

- `wazoo_create_world` takes a `name` and optional `description` and `schema`.
  The description appears in `wazoo_list_worlds`. Supply up to 100 SHACL
  triples in `schema`. Use integer objects for counts.
- `wazoo_update_quad` adds a fact. Set `previousObject` to replace an exact
  value. If the old fact is missing, nothing changes. It refuses a replacement
  whose new value is already stored, since that would only delete a fact.
- `wazoo_delete_quad` (opt-in) removes one exact fact.
- `wazoo_delete_world` (opt-in) takes a `worldId`. You have 30 days to restore the world.

Each triple takes a `subject`, `predicate`, and `object`. Use absolute IRIs
for subjects and predicates. Use a string for a literal or
`{"iri":"urn:ethan"}` for a reference. Quad tools also take a `worldId`
and an optional graph IRI in `graph`.

The Worlds API checks previews against stored shapes. Quad previews require
disabled inference. Each targeted read must fit one export page. MCP records the operation and platform
credential ID in `mcp_changes`. New MCP worlds enable fact provenance.
Existing worlds keep their provenance setting.

## Hosted World tokens

By default, `POST /v1/worlds/{worldId}/auth/tokens` issues a token with
`data:read` and `data:write` for 30 days. To limit access, pass a single scope
in `scopes`, for example `["data:read"]`. Set `ttlSeconds` to a value from 1 to
2,592,000 seconds. The response includes the expiry confirmed by Worlds API.

Patching a World to `SUSPENDED` blocks hosted token issuance and MCP access
before revoking its World-scoped keys. The request waits for revocation. If
Worlds API cannot confirm it, the platform returns 502 and keeps the World
suspended. Repeat the suspension request to retry. Reactivation does not
restore revoked keys.

A World that was suspended with an admin token can only be reactivated with one.
Its owner can delete it, but not restore it.

Namespace-wide keys and keys for other Worlds are unaffected. Enforcing
suspension for every data-plane request is tracked in [#22](https://github.com/wazootech/wazoo-api/issues/22).

## World identity

`worlds-api` mints canonical world IDs in `w_<ULID>` form and returns each as
`id`. World creation accepts a display name, not a client-supplied ID or slug;
Wazoo API stores the returned ID in `worlds.world_id`, exposes it as
`world.id`, and uses it as the `worldId` path parameter for every world-scoped
route. The `worlds` table is keyed by `world_id`; its `user_uid` owner reference
continues to scope authorization.

- Platform API tokens: `/v1/auth/api-tokens`
- Liveness: `GET /health`
- World-schema readiness: `GET /ready`
- OpenAPI-ish route list: `/openapi.json`

The TypeScript client, `@wazootech/client`, is generated from
`openapi/openapi.json` and lives in [`clients/typescript`](clients/typescript),
so a contract change and the client move in one pull request.

## Configuration

Required runtime variables:

- `DB`: Cloudflare D1 control-plane binding, configured by Wrangler.
- `WORLDS_API_URL`: data-plane API base URL.
- `WORLDS_API_ADMIN_KEY`: admin key accepted by `worlds-api`.
- `API_BASE_URL`: public base URL for this service.
- `WAZOO_ENV`: deployment environment label (`prod`, `preview`, `dev`, `test`).
- `WAZOO_PLATFORM_ADMIN_TOKEN`: global admin token used by health checks and
  server-to-server admin calls. Must be seeded in the control-plane database.
  See [CONTRIBUTING.md](CONTRIBUTING.md) for how to generate and seed it. For D1, use `pnpm run launch:seed-admin-d1` with the Cloudflare credentials and target database ID.

D1 provisioning:

- The control-plane D1 database is created and bound by Wrangler configuration.
- Apply `schema.sql` before deploying a new environment.
- Generate a fresh global admin token with `pnpm run launch:seed-admin-d1`.
  The database stores only its SHA-256 hash; save the printed plaintext only in
  the approved secret store and repository secret managers.

Optional Stripe variables:

- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_PRICE_ID`

`PRO_CHECKOUT_ENABLED` in `wrangler.toml` decides whether people on the Free plan
can start a Pro checkout. Only the text `"true"` allows it. It is `"false"` during
the alpha, because paid plans are not available yet. The API then reports
`checkoutAvailable: false`, so the Console shows no upgrade button. People who
already pay keep their plan and can manage or cancel it, and Stripe's webhooks
still work. To open paid plans, set it to `"true"` and merge.

## How many worlds an account can have

Accounts created since `WORLD_LIMIT_SINCE` can have `NEW_ACCOUNT_MAX_WORLDS`
worlds, and earlier ones 10. Both are set in `wrangler.toml`. A missing or
invalid value uses the default in
[`src/lib/world-limit.ts`](src/lib/world-limit.ts), which is also where the limit
of an account is decided. An account over its limit keeps its worlds.

These limits are about worlds on our storage. All of the worlds of an account
together, wherever they are stored, are limited to 10. `storageLocation` in a
world says where it is; it is absent when worlds-api did not say, and that counts as ours.
While an account is connected to its own Cloudflare, new worlds go there, so only
the 10 matter for them. When our limit refuses a new world, the error also
mentions connecting Cloudflare, if that is turned on for the user.

A deleted world does not count, but restoring it does. Admin tokens, which
`health:beta` uses, can go past the limit; `POST /v1/worlds` audits it.

A deleted world can only be restored, not patched. Restoring goes through
`POST /v1/worlds/{worldId}/undelete`, which counts it.

A world token can delete its world in `worlds-api` directly. So before we list or
count worlds, or show, delete or restore one, we ask `worlds-api` which of them
are deleted and take over its dates
([`src/lib/deleted-worlds.ts`](src/lib/deleted-worlds.ts)). If it does not
answer, nothing changes: a world stays listed and keeps its place.

The worlds of a new account can store 75 MB together, twice what one world can.
A deleted world counts for 30 days, until `worlds-api` erases it. `POST
/v1/worlds` sets this limit in `worlds-api` before it creates a world, and
creates none if that fails. A limit that was chosen for the account stays, also
when it was cleared with `null`. Admin tokens skip this, so health checks keep
the default. Worlds in a user's own Cloudflare account do not count.

## Credential access and account deletion

Reading embedding provider credentials requires `users.write`. The list and
detail endpoints expose a fingerprint and the last four characters of the key.

`DELETE /v1/users/me` deletes an account in this order:

1. Find the person's WorkOS user by email. WorkOS must answer with exactly one
   user with that email, or none.
1. Cancel Stripe billing, to avoid charging a deleted user. A missing
   subscription counts as canceled.
1. Mark the worlds deleted. New worlds stay blocked from here on.
1. Delete the WorkOS user. One that is already gone counts as deleted.
1. Delete our row. It holds the only copy of the email that step 1 needs.

A failed step stops the deletion with an error, and the person can retry. Until
Stripe delivers its webhook, the plan can still show Pro. Without
`WORKOS_API_KEY`, as on previews, nobody can delete an account.

To find WorkOS users whose account was deleted before step 4 existed, see
[`scripts/compare-workos-users.mjs`](scripts/compare-workos-users.mjs). It
deletes nothing.

## Health checks

- Local: `pnpm run health:local`
- Full flow: `pnpm run health:beta` (targets `API_BASE_URL`, default
  `http://localhost:8787`, and `WORLDS_API_URL`)

Add `--dry-run` to either, or to `pnpm run canary:prod`, to run it against an
in-memory mock with no network or token. That checks the script, not a service.

Both require `WAZOO_PLATFORM_ADMIN_TOKEN` to be set. They check `/ready` before
any world writes; `health:beta` checks readiness on both API services. `/health`
remains a liveness check and does not certify the schema. The scripts then
exercise the full alpha flow: user provisioning, world CRUD, token
lifecycle, chunk and quad import, search, SPARQL, usage/billing/limits, and soft
delete. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions.

## Development

```sh
pnpm install
cp .dev.vars.example .dev.vars
pnpm run dev
pnpm run typecheck
```

The control plane uses Cloudflare D1. Apply `schema.sql` through the approved D1 deployment/provisioning process before serving traffic.

Platform tokens use the `wzp_` prefix. Global admin tokens must be manually seeded with `kind = 'ADMIN'`, `user_uid = NULL`, and a scope containing `admin`.

Supported scopes include `users.read`, `users.write`, `worlds.read`, `worlds.write`, `worlds.delete` (MCP delete tools, never a default), `usage.read`, `billing.read`, `cloudflare.write` (connect or disconnect the
user's own Cloudflare account; console sessions have it, API tokens only when
asked for), and `admin`.

## Deployment

Cloudflare Worker:

```sh
pnpm run deploy:dry
pnpm run deploy
```

### Environments

Production (`wazoo-api`, `api.wazoo.dev`) is the only deployed environment
besides PR previews. The QA environment was retired on 2026-12-06: its
`wazoo-api-qa` Worker (`api-qa.wazoo.dev`) and the console's QA Worker were
deleted, and the rest of it (the `wazoo-api-qa` database and the `data-qa`
data plane) followed the same day. Previews now have their own resources
(wazootech/workspace#99).

### Production

Cloudflare Workers Builds is connected to this repository on the `wazoo-api`
Worker. On each push to `main` it runs the checks in its build command and then
`pnpm run deploy`, stamping the commit into `BUILD_GIT_SHA`; a failing check
stops the deploy. The commands and the build token are Worker settings in the
Cloudflare dashboard (Settings, Builds), and builds for other branches are off.
To redeploy the current `main`, retry its latest build on the Worker's
Deployments page. When the `Workers Builds: wazoo-api` check passes,
`post-deploy.yml` runs the production canary.

### PR previews

Previews run on the `wazoo-api-preview` Worker (`wrangler.preview.toml`), with
`WAZOO_ENV=preview`. It has its own D1 database, `wazoo-api-preview`, holding
`schema.sql` (the migrations in `migrations/` are folded into it), and calls
the data-plane preview at `https://preview.data.wazoo.dev`, never prod's. Every
preview shares that database: apply a new migration to it by hand before
exercising a PR that needs it, and note that every other preview sees it.
Branch code runs with the preview secrets, so treat write access to this repo
as access to them.

Cloudflare Workers Builds deploys `main` to the `wazoo-api-preview` Worker on every
push. Only the production branch builds: builds for other branches would run
unmerged code with a token that can reach other Workers, so they stay off. Its
settings (the Worker's Settings, Builds): production branch `main`, root
directory `/`, build command empty (Wrangler bundles `src/index.ts`), deploy command
`npx wrangler@4 deploy -c wrangler.preview.toml`, non-production branch builds off.

A branch preview is uploaded by hand, signed in to the Wazoo Cloudflare account
with `wrangler login`. Workers Previews need Wrangler 4.135 or newer, so these
use `npx wrangler@4`:

- **Main** deploys itself. To redeploy it by hand, from an up-to-date `main`:
  `npx wrangler@4 deploy -c wrangler.preview.toml`. It serves
  `https://preview.api.wazoo.dev`, the API that console previews fall back to.
- **A branch**: `npx wrangler@4 preview -c wrangler.preview.toml --name <name>`.
  It prints `https://<slug>.preview.api.wazoo.dev`; Cloudflare picks the slug
  (the `main` Preview is `main-ould`).

A Worker can't fetch another Worker's Preview (the request fails at Cloudflare
before it reaches the Worker), so every API preview calls the data plane's main
deployment, and a console preview's server code reaches only
`preview.api.wazoo.dev`. Browsers can reach any Preview. Console previews
(`*.preview.console.wazoo.dev`) are allowed by CORS on the `preview`
environment only, never prod. `CONSOLE_URL` is unset, which turns Stripe
checkout off.

Secrets live in the Infisical `preview` environment, folder
`/wazoo-api-preview`: `WORLDS_API_ADMIN_KEY` (preview-only, shared with
`worlds-api-preview`) and `WAZOO_PLATFORM_ADMIN_TOKEN` (its SHA-256 hash is
seeded in the preview database). Sign-in also needs WorkOS staging keys
(`WORKOS_API_KEY`, `WORKOS_CLIENT_ID`), and `RESEND_API_KEY` if the email flow
is exercised; add those to the folder, never prod's values. The Infisical sync of the same name puts the
folder on the Worker (the main deployment). A Preview reads the Preview base
config instead, so after changing a value, copy it there too without printing
it:

```sh
infisical run --env=preview --path=/wazoo-api-preview --   node -e "process.stdout.write(process.env.WAZOO_PLATFORM_ADMIN_TOKEN)" |
  npx wrangler@4 preview base-config secret put WAZOO_PLATFORM_ADMIN_TOKEN -c wrangler.preview.toml
```

Check the config with `pnpm run preview:dry`.

GitHub Actions checks pull requests and `main`. It holds no Cloudflare or Infisical credential and deploys nothing.

Docker Compose is not a supported runtime for this service because D1 is a
Cloudflare-managed binding. Use Wrangler for local development and D1 schema
initialization.

## Authentication rate limits

Requests with the required fields count toward separate per-IP windows.
`POST /v1/auth/login` allows five requests per minute. It always returns the same
acknowledgment, so it does not reveal which emails are in use. `POST /v1/auth/verify` allows ten
attempts per minute. Further attempts return 429.

The headers follow [IETF HTTPAPI draft 12](https://www.ietf.org/archive/id/draft-ietf-httpapi-ratelimit-headers-12.html).

```http
RateLimit-Policy: "verify";q=10;w=60
RateLimit: "verify";a=0;w=17
Retry-After: 17
```

The policy gives the request quota and window in seconds. The second header
gives available requests and seconds left in this window. When availability
reaches zero, wait for that window to end. On a verification 429, wait at
least the number of seconds in `Retry-After`. World and usage quotas have no
automatic reset. Their 429 responses recommend a minimum 60-second backoff.
Resolve the quota before retrying.

An hourly job deletes the counters whose window has ended, because their keys
hold IP addresses, hashes of emails and user IDs.
