// Local health test for wazoo-api
// Usage: node scripts/local-health.mjs [baseUrl] [--dry-run]
//   Defaults to http://localhost:8787 for wrangler dev
//   Set WAZOO_PLATFORM_ADMIN_TOKEN env var for authenticated tests
//   With --dry-run, runs against an in-memory mock and needs no token

import "./lib/dry-run.mjs"; // First: the modules below read argv and env.
import { checkTokens, checkUser } from "./local-health/account.mjs";
import {
  ADMIN_TOKEN,
  assertOk,
  BASE_URL,
  counts,
} from "./local-health/harness.mjs";
import { redact } from "./lib/redact.mjs";
import { checkPublic, checkRejections } from "./local-health/public.mjs";
import { checkWorlds } from "./local-health/worlds.mjs";

// ── Start ──

console.log(`\nWazoo API local health test`);
console.log(`  Base URL: ${BASE_URL}`);
console.log(
  `  Admin token: ${ADMIN_TOKEN ? "set" : "NOT SET (auth tests skipped)"}\n`,
);

const readyResponse = await fetch(`${BASE_URL}/ready`);
await assertOk(readyResponse);
const readyBody = await readyResponse.json();
if (readyBody.status !== "ready") {
  throw new Error(`Readiness preflight failed: status is ${redact(readyBody.status)}`);
}
console.log(`  PASS  GET /ready confirms canonical world identity schema`);

await checkPublic();
await checkRejections();
await checkUser();
await checkWorlds();
await checkTokens();

// ── Results ───

const { passed, failed } = counts;
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
process.exit(failed > 0 ? 1 : 0);
