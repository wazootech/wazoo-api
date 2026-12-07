/**
 * check-package installs the published form of this package into an empty
 * project and uses it the way a consumer would: both exports load on Node.js,
 * Bun and Deno, a real request to a local server works on all three, and the
 * types compile without `skipLibCheck`. The source tests cannot see a missing
 * file or a wrong `exports` path.
 *
 * Usage: `bun scripts/check-package.ts [target]`. The target is a tarball path
 * or a registry spec such as `<package name>@<version>`. Without one, it packs
 * the current `dist/`, so run `bun run build` first.
 */
import { deepStrictEqual } from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { runTool } from "./run-tool.ts";

const repository = resolve(import.meta.dirname, "..");
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"));
const { name } = readJson(join(repository, "package.json")) as { name: string };
/** expectedExports is every name the main export must have, by kind. */
const expectedExports = readJson(
  join(repository, "scripts/package-exports.json"),
) as { values: string[]; types: string[] };
const project = mkdtempSync(join(tmpdir(), "check-package-"));

/** installTarget installs the argument, or a fresh pack, into the project. */
function installTarget(argument: string | undefined): void {
  let target = argument;
  if (target === undefined) {
    const pack = ["pack", "--silent", "--pack-destination", project];
    target = join(project, runTool(repository, "npm", pack));
  } else if (!target.startsWith(`${name}@`)) {
    target = resolve(target);
  }
  writeFileSync(
    join(project, "package.json"),
    '{"private":true,"type":"module"}',
  );
  // Without --prefer-online, a retry reuses npm's 5-minute-old listing.
  const flags = ["--prefer-online", "--no-audit", "--no-fund"];
  runTool(project, "npm", ["install", ...flags, target]);
}

/** assertTypes compiles an import of every exported name, with strict settings. */
function assertTypes(): void {
  const names = [...expectedExports.values, ...expectedExports.types];
  writeFileSync(
    join(project, "types.ts"),
    `import type { ${names.join(", ")} } from "${name}";
import spec from "${name}/openapi.json" with { type: "json" };
export const title: string = spec.info.title;
`,
  );
  const flags =
    "--noEmit --strict --module nodenext --target es2022 --lib es2022,dom --skipLibCheck false";
  const compiler = join(repository, "node_modules/typescript/bin/tsc");
  runTool(project, "node", [compiler, ...flags.split(" "), "types.ts"]);
  // Deno brings its own declarations of fetch, Request and Response.
  runTool(project, "deno", ["check", "types.ts"]);
}

/** probeFromRegistry loads the package through Deno's own npm client. */
function probeFromRegistry(version: string): string {
  const empty = join(project, "deno");
  mkdirSync(empty);
  copyFileSync(join(project, "probe.mjs"), join(empty, "probe.mjs"));
  // Deno skips day-old releases by default, and this one is minutes old.
  const flags =
    "run --no-config --node-modules-dir=none --minimum-dependency-age=0 --allow-net=127.0.0.1";
  const probe = ["probe.mjs", `npm:${name}@${version}`];
  return runTool(empty, "deno", [...flags.split(" "), ...probe]);
}

function check(argument: string | undefined): void {
  installTarget(argument);
  const installed = join(project, "node_modules", name);
  // The generated files name no license, so this file is the only copy that ships.
  if (!existsSync(join(installed, "THIRD_PARTY_NOTICES.md"))) {
    throw new Error("THIRD_PARTY_NOTICES.md is missing from the package");
  }
  assertTypes();

  const source = join(repository, "scripts/package-probe.mjs");
  copyFileSync(source, join(project, "probe.mjs"));
  const probe = ["probe.mjs", name];
  const expected = runTool(project, "node", probe);
  deepStrictEqual(
    (JSON.parse(expected) as { exports: string[] }).exports,
    expectedExports.values,
    "the package's exports differ from scripts/package-exports.json",
  );
  const deno = ["run", "--allow-net=127.0.0.1", ...probe];
  const seen: Record<string, string> = {
    bun: runTool(project, "bun", probe),
    deno: runTool(project, "deno", deno),
  };
  const { version } = readJson(join(installed, "package.json")) as {
    version: string;
  };
  if (argument?.startsWith(`${name}@`)) {
    seen["deno (npm:)"] = probeFromRegistry(version);
  }
  for (const [runtime, output] of Object.entries(seen)) {
    if (output === expected) continue;
    throw new Error(`${runtime} differs from node:\n${output}\n${expected}`);
  }
  console.log(expected);
  console.log(
    `${name}@${version}: both exports load, the types compile, and node, ${Object.keys(seen).join(", ")} agree.`,
  );
}

try {
  check(process.argv[2]);
} finally {
  rmSync(project, { recursive: true, force: true });
}
