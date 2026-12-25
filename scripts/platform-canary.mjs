#!/usr/bin/env node

/**
 * Credential-free platform canary. Read-only: GET requests only, no admin
 * token, no writes. Asserts that each deployed service is reachable, ready,
 * and that its protected routes reject unauthenticated callers.
 *
 * It does not prove secrets are correct. A bad secret surfaces as a runtime
 * error; this canary only proves the production deployment is up and
 * enforcing its auth boundary.
 *
 * Env:
 *   CANARY_ENV      "prod" (the default and only value)
 *   API_BASE_URL    override the management API base URL
 *   WORLDS_API_URL  override the data API base URL
 *   CONSOLE_URL     override the console base URL
 *
 * With --dry-run, checks an in-memory mock instead of production.
 *
 * Exits non-zero if any assertion fails.
 */

import "./lib/dry-run.mjs";
import { target } from "./lib/env.mjs";
import { redact } from "./lib/redact.mjs";
import { createChecks } from "./platform-canary/checks.mjs";

const HOSTS = {
  prod: {
    api: "api.wazoo.dev",
    worlds: "data.wazoo.dev",
    console: "console.wazoo.dev",
  },
};

const env = process.env.CANARY_ENV ?? "prod";
const hosts = HOSTS[env];
if (!hosts) {
  console.error(`CANARY_ENV must be "prod", got "${env}"`);
  process.exit(1);
}

let API, WORLDS, CONSOLE;
try {
  API = target("API_BASE_URL", process.env.API_BASE_URL, hosts.api);
  WORLDS = target("WORLDS_API_URL", process.env.WORLDS_API_URL, hosts.worlds);
  CONSOLE = target("CONSOLE_URL", process.env.CONSOLE_URL, hosts.console);
} catch (err) {
  console.error(String(err.message ?? err));
  process.exit(1);
}

const checks = createChecks({ API, WORLDS, CONSOLE });

console.log(`Canary (${env}): ${API} / ${WORLDS} / ${CONSOLE}`);

let failed = 0;
for (const [name, run] of checks) {
  let problem;
  try {
    problem = await run();
  } catch (err) {
    problem = `request failed: ${String(err)}`;
  }
  if (problem) {
    failed++;
    console.error(`FAIL ${name}: ${redact(problem)}`);
  } else {
    console.log(`ok   ${name}`);
  }
}

if (failed > 0) {
  console.error(`${failed} of ${checks.length} canary checks failed`);
  process.exit(1);
}
console.log(`all ${checks.length} canary checks passed`);
