/**
 * check-generated regenerates the client from the repository's OpenAPI document
 * and fails if `src/generated/` changed, so a contract change can't merge while
 * leaving the client behind. CI runs it in every pull request that touches the
 * spec or this package.
 */
import { resolve } from "node:path";
import process from "node:process";
import { runTool } from "./run-tool.ts";

const root = resolve(import.meta.dirname, "..");
runTool(root, "bun", ["run", "generate"]);
const changed = runTool(root, "git", [
  "status",
  "--porcelain",
  "--",
  "src/generated",
]);
if (changed !== "") {
  console.error(
    `src/generated/ is out of date with openapi/openapi.json:\n${changed}\nRun \`bun run generate\` in clients/typescript and commit the result.`,
  );
  process.exit(1);
}
console.log("src/generated/ matches openapi/openapi.json");
