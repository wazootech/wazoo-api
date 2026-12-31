# Secret Registry

## Canonical source: Infisical

The canonical source for every runtime secret is the
[Infisical](https://infisical.com) project `wazoo-n-jx-j`. That project's
topology — its environments, folder layout, live inventory, the Cloudflare
Worker syncs, and the rule for where a new secret goes — is recorded in the
private company wiki, `wazootech/brain.wazoo.dev`
(`wiki/Infisical_(Vault).md`); this file
records only how wazoo-api consumes it.

- There is no `dev` environment in the vault. Local development brings its own
  resources: a gitignored `.dev.vars` copied from `.dev.vars.example`, holding
  values you choose yourself (see `CONTRIBUTING.md`). Vault values are never
  copied into local files.
- The vault's environments are `prod` and `preview` (PR previews, folder
  `/wazoo-api-preview`; wazootech/workspace#99). The QA environment was retired
  and deleted on 2026-12-06; the Infisical `qa` environment left from it is
  being removed and no sync reads it for previews.
- This repo has **no** `.infisical.json`, so `infisical` cannot resolve the
  project from `repos/wazoo-api` on its own. For `infisical run` commands, run from a
  checkout that carries the link (`repos/worlds-api` does), or pass the project
  id explicitly. (An earlier revision of this file claimed a committed
  `.infisical.json` at this repo root; no such file exists.)
- Deployed Worker secrets are owned by an **Infisical Cloudflare Workers Secret
  Sync**, configured in the Infisical dashboard (Project Integrations → Secret
  Syncs). `wrangler deploy` is plain and sets no secrets; provisioning happens
  continuously, independently of deploys.
- Secret **values** are never documented here or in any other file — only
  names, environments, owners, and rotation dates.

## wazoo-api

| Secret | Infisical env | Prod Worker | Local dev | Notes |
| --- |---|---|---|---|
| `WORLDS_API_ADMIN_KEY` | prod, preview | via sync | own value | Platform→data-plane admin key (`wzw_` prefix). Sent **as a bearer token** by `src/lib/worlds-client.ts:16` when wazoo-api calls worlds-api. worlds-api's `authorize()` accepts it, bypassing `api_keys`. |
| `WAZOO_PLATFORM_ADMIN_TOKEN` | prod, preview | via sync | own value | Platform→platform admin credential (`wzp_` prefix). Authenticated **into** wazoo-api via `src/routes/auth/workos.ts` — the `Authorization: Bearer` token checked for admin route access. |
| `WORKOS_API_KEY` | prod (preview: pending staging keys) | via sync | own value | WorkOS SSO API key (`sk_` prefix). Used in `src/routes/auth/login.ts` and `src/routes/auth/verify.ts` to exchange auth codes and refresh sessions, and in `src/lib/workos-users.ts` to find and delete the user of a deleted account. It must belong to the same WorkOS environment as the Console's key and be allowed to read and delete users. Never give previews or local setups the prod key: deleting an account there would delete the prod user. |
| `WORKOS_CLIENT_ID` | prod (preview: pending staging keys) | via sync | own value | WorkOS OIDC client identifier. Used alongside `WORKOS_API_KEY` in `src/routes/auth/verify.ts`. |
| `RESEND_API_KEY` | prod (`/wazoo-api`) | ⚠️ see provenance gap | n/a | Resend API key (`re_` prefix). Used in `src/lib/email.ts:14` for transactional email. **The prod binding has no vault source** (see §5). |
| `CLOUDFLARE_OAUTH_CLIENT_ID`, `CLOUDFLARE_OAUTH_CLIENT_SECRET` | prod | via sync | unset | Our OAuth client at Cloudflare, for users who connect their own account. Used in `src/lib/cloudflare/oauth.ts`, only when `CLOUDFLARE_CONNECT_ENABLED` or `CLOUDFLARE_CONNECT_USERS` allows it. |
| `CLOUDFLARE_CONNECT_ENABLED` | **not a secret** | `[vars]` | optional | `true` lets users connect their own Cloudflare account. Turn it on only after the migration ran and the OAuth client allows the scopes in `src/lib/cloudflare/oauth.ts`. |
| `CLOUDFLARE_CONNECT_USERS` | **not a secret** | `[vars]` | optional | Lets only these users connect, while `CLOUDFLARE_CONNECT_ENABLED` is not `true`: SHA-256 hashes of user IDs, in hex, with commas between. This repository is public, so never list a user ID or an e-mail address. |
| `OTP_FROM_ADDRESS` | **not a secret** | `[vars]` | optional | "From" address for OTP emails. Read in `src/lib/email.ts`; set in `wrangler.toml` to `Wazoo <noreply@mail.wazoo.dev>` (the code default). Not in the vault. |

### Non-secret configuration

`WAZOO_ENV`, `PORT`, `CORS_ORIGINS`, and routing knobs are configuration, not
secrets. They live in `wrangler.toml` `[vars]` or in the local
shell, and are deliberately **not** in the vault.

## Runtime delivery

| Target | Path |
| --- | --- |
| Local dev | `pnpm run dev` → `wrangler dev`, reading your own gitignored `.dev.vars`. No vault involvement. |
| Prod Worker | Infisical Secret Sync (project `wazoo-n-jx-j`, source `/wazoo-api`, env `prod`) → script `wazoo-api`. Deletion protection **on**. |
| Preview Worker | Infisical Secret Sync `wazoo-api-preview` (source `/wazoo-api-preview`, env `preview`) → script `wazoo-api-preview`, its main deployment. Workers Previews read the Preview base config, set from the same folder by hand (README, "PR previews"). |
| Production deploys | Cloudflare Workers Builds, with a build token held by Cloudflare. GitHub Actions reads no vault secret and deploys nothing. `wrangler deploy` sets no Worker secrets; the Worker copies belong to the sync. |

The Infisical Secret Sync that targeted the deleted `wazoo-api-qa` script
(source `/wazoo-api`, env `qa`) must be removed by the owner in the Infisical
dashboard.

## Operational notes

- **You hold both admin keys.** Unlike worlds-api (which holds only the data-plane
  key) and the console (which holds only the platform token), wazoo-api holds
  both: `WAZOO_PLATFORM_ADMIN_TOKEN` authenticates **into** wazoo-api, and
  `WORLDS_API_ADMIN_KEY` authenticates wazoo-api **as a client of** worlds-api.
  Deleting either copy breaks a real call path.

- **Verify, don't assume.** `npx wrangler secret list` should show the secret
  names in the table above on the prod Worker.

- **Rotation** is a vault edit: change the value in Infisical and let the sync
  push it. The `preview` and `prod` values must differ by design. For
  previews, also copy the new value into the Preview base config.

- **Deletion protection is on for the prod sync.** It will not remove a secret
  from the Worker when it disappears from `/wazoo-api`.

## §5 — Provenance gaps

Measured 2026-10-18. The Worker bindings were cleaned up in the folder
migration (tracker [wazootech/brain.wazoo.dev#57](https://github.com/wazootech/brain.wazoo.dev/issues/57)):
`CLOUDFLARE_API_TOKEN` and `WORKOS_COOKIE_PASSWORD`, which this service never
reads, were deleted from both Workers, and the console Workers lost their own
unused bindings. One gap remains. `OTP_FROM_ADDRESS` is not a secret and is configured in
`wrangler.toml` `[vars]`; the direct Worker secrets of the
same name were deleted so the var is the only source.

1. **`RESEND_API_KEY` prod binding was set outside the vault.** Resolved
   2026-10-18: a reissued prod key now lives at `/wazoo-api` in `prod`, so the
   sync owns the binding.

## Single source of truth for `WORLDS_API_ADMIN_KEY`

The canonical value lives at the root of the shared `wazoo-n-jx-j` project,
environment `prod`. The service folders (`/wazoo-api`, `/worlds-api`)
each hold a **literal copy**, not an Infisical reference (checked 2026-10-18),
so rotating the key means editing root and both folders in the same
environment, then letting the syncs publish. wazoo-api must send the prod value when
calling the prod Worker; a preview pair uses its own value.

## Outstanding work

| Action | Status |
| --- | --- |
| Move `OTP_FROM_ADDRESS` to `wrangler.toml` `[vars]` | **Done** — set in both envs; delete the two direct Worker secrets before the deploy |
| Vault a reissued `RESEND_API_KEY` in `/wazoo-api` `prod` | **Done** 2026-10-18 |
| Point each sync at its service folder; delete unused Worker bindings | **Done** 2026-10-18 |

Last audited: 2026-10-18
