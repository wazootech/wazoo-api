# Agent guidelines

## What this repo is

This folder (`clients/typescript` in `wazoo-api`) holds the TypeScript Wazoo
Platform client package, generated from the repository's OpenAPI document at
`../../openapi/openapi.json`. It is its own Bun package, separate from the
server's pnpm project: run its commands from this folder.

## How to work here

- Treat OpenAPI synchronization and generated output as deliberate operations.
- Use `bun run ci` for normal validation (fmt, lint, type check,
  tests and the generated client check).
- Run `bun run generate` to regenerate the client from `../../openapi/openapi.json`.
  A change to the server's contract regenerates the client in the same pull
  request; `bun run generated:check` fails otherwise.
- Keep package exports, generated clients, and README examples aligned.
- `package.json` is the manifest of the npm package (`@wazootech/client`).
  `bun run build` makes `dist/` with tsdown, which needs Node.js 22.18 or 24.11
  and newer. The package has no runtime dependencies.
- `bun run check:package` packs `dist/`, installs the file in an empty project,
  and uses it on Node.js, Bun and Deno, which must all be on your PATH. Run
  `bun run build` first. It is not part of `bun run ci`; CI runs it on Linux and
  Windows.
- `scripts/package-exports.json` lists every exported name. When regenerating the
  client adds or removes one, update the list in the same pull request.

## Cross-repo impact

- You are consumed as a **published package**. A merged change here is not
  available to `wazoo-console` or `wazoo-cli` until it is published, so a
  downstream typecheck can fail against a stale published version even when
  every PR involved is correct. Say which published version downstream needs.

## Code health

Family-wide rules live in the
[wazootech workspace constitution](https://github.com/wazootech/workspace/blob/main/AGENTS.md#code-health-standards);
this repo's specifics:

- Before pushing, run `bun run ci` (fmt, lint, check, test, generated client).
- Never hand-edit `src/generated/`; regenerate it.
- Oxlint (`bun run lint`) keeps `typescript/no-explicit-any` on; generated code is excluded from fmt,
  lint, and the code-health report.
- `.github/workflows/client-ts.yml` runs these checks, on Bun's `1.x` line, only
  when this folder or the spec changes. The repository's `code-health.yml` and
  `secret-scan.yml` cover this folder too.
- A client change is not available downstream until it is published, and
  publishing needs approval.
- Merging a new `version` in `package.json` publishes it to npm
  (`.github/workflows/publish-client-ts.yml`); see
  [Releases](README.md#releases). Never run `npm publish` by hand.
