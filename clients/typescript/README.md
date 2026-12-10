<p align="center">
  <a href="https://docs.wazoo.dev">
    <img src="https://wazoo.dev/assets/wazoo.svg" alt="Wazoo Worlds" width="120" />
  </a>
  <br /><br />
  <em>TypeScript client for the Wazoo Platform API.</em>
  <br /><br />
  <a href="https://www.npmjs.com/package/@wazootech/client"><img src="https://img.shields.io/npm/v/%40wazootech%2Fclient" alt="npm" /></a>
  <a href="https://www.npmjs.com/package/@wazootech/client"><img src="https://img.shields.io/npm/dm/%40wazootech%2Fclient" alt="npm downloads" /></a>
  <a href="https://github.com/wazootech/wazoo-api/tree/main/clients/typescript"><img src="https://img.shields.io/badge/GitHub-black?logo=github" alt="GitHub" /></a>
  <a href="https://deepwiki.com/wazootech/wazoo-api"><img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" /></a>
</p>

TypeScript client for the Wazoo Platform API at `api.wazoo.dev`.

This package lives in the Wazoo API repository, under `clients/typescript`, and
is generated from that repository's OpenAPI document (`openapi/openapi.json`).
Use it for management-plane operations: users, Worlds, platform tokens, World
data-plane tokens, usage, limits, and beta billing.

For data-plane graph operations against `data.wazoo.dev`, use the Worlds
SDK/custom data-plane client instead.

## Install

```sh
npm install @wazootech/client     # Node.js 22 or newer
bun add @wazootech/client         # Bun
deno add npm:@wazootech/client    # Deno
```

Deno waits a day before it installs a new release. To get one sooner, add
`--minimum-dependency-age=0` to the command.

Versions up to 0.7.1 were published on JSR as `@wazoo/client`. Only the name and
the registry changed: both import paths and every export are the same.

## Usage

```ts
import { createClient, listWorlds } from "@wazootech/client";

const client = createClient({
  baseUrl: "https://api.wazoo.dev",
  auth: process.env.WAZOO_PLATFORM_TOKEN,
});

const response = await listWorlds({
  client,
  query: { email: "user@example.com" },
});

console.log(response.data?.worlds);
```

You can also configure the shared client once and leave `client` out of each
call. On Deno, versions up to 0.7.2 need this: a call that gets its own `client`
returns an error there, because Deno gives that option another meaning.

```ts
import { client, listWorlds } from "@wazootech/client";

client.setConfig({
  baseUrl: "https://api.wazoo.dev",
  auth: process.env.WAZOO_PLATFORM_TOKEN,
});

const response = await listWorlds({ query: { email: "user@example.com" } });
```

The OpenAPI document that the client is generated from is exported as
`@wazootech/client/openapi.json`.

## Development

Requires Bun 1.4.5 or newer (`bun fmt` and `bun check` need it).

```sh
bun install --frozen-lockfile
bun run ci
bun run build && bun run check:package
```

The last line builds the npm package, installs it in an empty project, and uses
it on Node.js, Bun and Deno, which must all be on your PATH.

Run `bun run generate` to regenerate `src/generated/` from the repository's
`openapi/openapi.json` via `@hey-api/openapi-ts`. When the server's API changes,
regenerate in the same pull request: CI runs `bun run generated:check`, which
fails if `src/generated/` no longer matches the spec.

Until 0.7.3 this package was developed in
[`wazootech/wazoo-client-ts`](https://github.com/wazootech-archive/wazoo-client-ts).

## Releases

To publish a version, bump `version` in `package.json` in a pull request (a
patch, unless the change breaks callers) and merge it. There is no tag or GitHub
release to create. A merge that doesn't change the version publishes nothing.

The Publish workflow runs the tests, stops if the generated client is out of
date, checks the packed file on Node.js, Bun and Deno, and publishes that same
file. A version with a suffix, such as
`0.8.0-rc.0`, goes to the `next` tag instead of `latest`.

npm accepts the publish because the `publish-client-ts.yml` workflow is the package's
trusted publisher, so there is no npm token to store or rotate. After publishing,
a second job installs the new version from npm and checks it. If only that job
fails, re-run it on its own.
