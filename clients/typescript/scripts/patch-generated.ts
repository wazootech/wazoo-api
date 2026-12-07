/**
 * patch-generated fixes the generated client after `openapi-ts` writes it, so
 * that regenerating keeps the fix. `bun run generate` runs it.
 *
 * The generated client spreads its call options into `new Request(url, init)`.
 * Those options include `client`, which Deno reads as a `Deno.HttpClient`, so a
 * call with its own `client` failed on Deno (wazootech/worlds-client-ts#42). The patch
 * leaves `client` out of the init. Upstream: hey-api/hey-api#4177. Once a
 * release fixes it, this script fails on the changed code: bump the pin, then
 * delete this script.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Patch is one exact replacement in one generated file. */
interface Patch {
  /** file is the path under `src/generated/`. */
  file: string;
  /** before is the generated code, which must occur exactly once. */
  before: string;
  after: string;
}

const note =
  "// Patched by scripts/patch-generated.ts: Deno reads `client` as a Deno.HttpClient.";

const patches: Patch[] = [
  {
    file: "client/client.gen.ts",
    before: `      const requestInit: ReqInit = {
        redirect: 'follow',
        ...opts,
`,
    after: `      ${note}
      const { client: _client, ...init } = opts as typeof opts & { client?: unknown };
      const requestInit: ReqInit = {
        redirect: 'follow',
        ...init,
`,
  },
  {
    file: "core/serverSentEvents.gen.ts",
    before: `        const requestInit: RequestInit = {
          redirect: 'follow',
          ...options,
`,
    after: `        ${note}
        const { client: _client, ...init } = options as typeof options & { client?: unknown };
        const requestInit: RequestInit = {
          redirect: 'follow',
          ...init,
`,
  },
];

const generated = resolve(import.meta.dirname, "../src/generated");
for (const { file, before, after } of patches) {
  const path = join(generated, file);
  const source = readFileSync(path, "utf8");
  if (source.includes(after)) continue;
  if (source.split(before).length !== 2) {
    throw new Error(
      `${file} changed shape, so patch-generated.ts cannot apply its fix; check whether @hey-api/openapi-ts now fixes hey-api/hey-api#4177`,
    );
  }
  writeFileSync(path, source.replace(before, after));
  console.log(`patched ${file}`);
}
