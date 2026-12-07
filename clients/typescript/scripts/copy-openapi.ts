/**
 * copy-openapi copies the repository's OpenAPI document into this package as
 * `openapi.json`, so the package can ship it as `./openapi.json`. npm only packs
 * files inside the package folder, and the spec of record lives at the
 * repository root. `bun run build` runs it; the copy is gitignored.
 */
import { copyFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
copyFileSync(
  resolve(root, "../../openapi/openapi.json"),
  resolve(root, "openapi.json"),
);
