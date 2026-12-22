import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Pins what each operational script prints, returns and requests. The snapshot
// was recorded from the scripts as they were before the split (756cec5), so a
// mismatch means live behavior changed. Nothing here reaches the network.

const TOKEN = "wzp_mock-admin";
const LOCAL = "localhost:8787";
const dir = mkdtempSync(join(tmpdir(), "script-golden-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Options = {
  args?: string[];
  env?: Record<string, string>;
  faults?: Record<string, number>;
};

let runs = 0;

function node(args: string[], env: Record<string, string>) {
  const { PATH = "", SystemRoot = "" } = process.env;
  return spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { PATH, SystemRoot, ...env },
  });
}

function run(script: string, { args = [], env, faults = {} }: Options = {}) {
  const trace = join(dir, `${runs++}.log`);
  const result = node(
    [
      "--import",
      "./tests/helpers/script-trace.mjs",
      `scripts/${script}.mjs`,
      ...args,
    ],
    {
      SCRIPT_TRACE: trace,
      SCRIPT_FAULTS: JSON.stringify(faults),
      WAZOO_PLATFORM_ADMIN_TOKEN: TOKEN,
      ...env,
    },
  );
  // An uncaught error prints file paths; keep only its message.
  const uncaught = /^Error: .*$/m.exec(result.stderr)?.[0];
  const requests = existsSync(trace) ? readFileSync(trace, "utf8") : "";
  // The mock issues w_1 IDs; w_0 IDs are the ones local-health randomizes.
  const stable = (text: string) =>
    text.replace(/w_0[0-9a-z]{25}/g, "<random world>").split("\n");
  return {
    status: result.status,
    stdout: stable(result.stdout),
    stderr: uncaught ?? stable(result.stderr),
    requests: stable(requests),
  };
}

const cases: [string, string, Options?][] = [
  ["private-beta-health", "passes"],
  [
    "private-beta-health",
    "uses every override",
    {
      env: {
        API_BASE_URL: "http://localhost:9000/v1",
        WORLDS_API_URL: "http://localhost:9001/",
        WAZOO_HEALTH_RUN_ID: "run",
        WAZOO_HEALTH_EMAIL: "a@b.test",
        WAZOO_HEALTH_WORLD: "one",
        WAZOO_HEALTH_WORLD_2: "two",
      },
      faults: {
        "POST localhost:9001/worlds/w_10000000000000000000000001/search": 500,
      },
    },
  ],
  [
    "private-beta-health",
    "stops without a token",
    { env: { WAZOO_PLATFORM_ADMIN_TOKEN: "" } },
  ],
  ["local-health", "passes"],
  [
    "local-health",
    "skips when the quota is exceeded",
    { faults: { [`POST ${LOCAL}/v1/worlds`]: 429 } },
  ],
  [
    "local-health",
    "counts failures",
    {
      args: ["http://127.0.0.1:9000"],
      faults: {
        "GET 127.0.0.1:9000/health": 500,
        "POST 127.0.0.1:9000/v1/worlds": 502,
        "GET 127.0.0.1:9000/v1/auth/api-tokens": 403,
      },
    },
  ],
  [
    "local-health",
    "stops when not ready",
    { faults: { [`GET ${LOCAL}/ready`]: 503 } },
  ],
  [
    "local-health",
    "refuses a remote host",
    { args: ["https://api.wazoo.dev"] },
  ],
  [
    "local-health",
    "stops without a token",
    { env: { WAZOO_PLATFORM_ADMIN_TOKEN: "" } },
  ],
  ["platform-canary", "passes"],
  [
    "platform-canary",
    "retries, then reports each failure",
    {
      faults: {
        "GET api.wazoo.dev/ready": 503,
        "GET data.wazoo.dev/openapi.json": 500,
        "GET data.wazoo.dev/worlds": 200,
        "GET console.wazoo.dev/api/health": 0,
        "GET console.wazoo.dev/worlds": 200,
      },
    },
  ],
  ["platform-canary", "refuses another env", { env: { CANARY_ENV: "qa" } }],
  [
    "platform-canary",
    "refuses another host",
    { env: { API_BASE_URL: "https://example.com" } },
  ],
];

describe("operational scripts", { timeout: 30_000 }, () => {
  it.each(cases)("%s %s", (script, _name, options) => {
    expect(run(script, options)).toMatchSnapshot();
  });
});
