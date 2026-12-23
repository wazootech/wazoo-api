import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { sha256Hex } from "../src/lib/crypto";
import { newAccountCap } from "../src/lib/new-account-cap";
import { createTestD1, type TestD1 } from "./helpers/d1-test-adapter";

const redeem = vi.hoisted(() => vi.fn());
vi.mock("@workos-inc/node", () => ({
  WorkOS: class {
    userManagement = { authenticateWithMagicAuth: redeem };
  },
}));

const ADMIN = "wzp_test-admin-token";
const OLD = "old@example.com";
const HEALTH = "health+run1@wazoo.dev";
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let dir: string;
let d1: TestD1;
let env: Bindings;
let logged: MockInstance;
let nextIp = 0;

async function call(
  path: string,
  body?: object,
  bearer = ADMIN,
  method = body ? "POST" : "GET",
) {
  const res = await app.request(
    path,
    {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        "cf-connecting-ip": `198.51.100.${nextIp++ % 250}`,
      },
      body: body && JSON.stringify(body),
    },
    env,
    ctx,
  );
  const json = (await res.json().catch(() => ({}))) as {
    token?: string;
    error?: { code: string; message: string };
  };
  return { ...json, status: res.status };
}

const answers = { ageConfirmed: true, country: "US" };
/** Every route that can create an account. */
const signUps = {
  workos: (email: string) => call("/v1/auth/workos", { email, ...answers }),
  verify: (email: string) =>
    call("/v1/auth/verify", { email, code: "000000", ...answers }),
  admin: (email: string) =>
    call(
      `/v1/users/me?email=${encodeURIComponent(email)}&ageConfirmed=true&country=US`,
    ),
};
const { workos: signUp } = signUps;

function run(statement: string) {
  const client = new DatabaseSync(join(dir, "test.db"));
  client.exec(statement);
  client.close();
}
function column(statement: string) {
  const client = new DatabaseSync(join(dir, "test.db"));
  const rows = client.prepare(statement).all();
  client.close();
  return rows.map((row) => Object.values(row)[0]);
}
const emails = () => column("SELECT email FROM users ORDER BY email");

const FULL = {
  status: 400,
  error: { code: "ALPHA_FULL", message: "The alpha is full for now." },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wazoo-api-cap-"));
  run(readFileSync("schema.sql", "utf8"));
  // An account from before the cap started takes no place.
  run(
    `INSERT INTO users (uid, email, create_time) VALUES ('old', '${OLD}', '2026-11-30T23:59:59.999Z')`,
  );
  d1 = createTestD1(join(dir, "test.db"));
  env = {
    DB: d1,
    WORLDS_API_URL: "http://localhost:9999",
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN,
    WAZOO_ENV: "test",
    WORKOS_API_KEY: "fake-workos-key",
    WORKOS_CLIENT_ID: "fake-client",
    MAX_NEW_ACCOUNTS: "2",
    NEW_ACCOUNTS_SINCE: "2026-12-01T00:00:00Z",
  };
  redeem.mockResolvedValue({});
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  d1.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

describe.each(Object.entries(signUps))("through %s", (_name, join) => {
  it("creates accounts up to the cap, then refuses and writes nothing", async () => {
    expect((await join("a@example.com")).status).toBe(201);
    expect((await join("b@example.com")).status).toBe(201);
    const tokens = column("SELECT uid FROM platform_api_tokens");
    const audits = column("SELECT uid FROM admin_audit_events");

    expect(await join("c@example.com")).toEqual(FULL);
    expect(emails()).toEqual(["a@example.com", "b@example.com", OLD]);
    expect(column("SELECT uid FROM platform_api_tokens")).toEqual(tokens);
    expect(column("SELECT uid FROM admin_audit_events")).toEqual(audits);
  });

  it("lets everyone with an account in at the cap", async () => {
    await join("a@example.com");
    await join("b@example.com");
    for (const email of [OLD, "a@example.com", "b@example.com"]) {
      expect((await join(email)).status).toBeLessThan(300);
    }
  });

  it("gives the last place to one of several people", async () => {
    await join("a@example.com");
    const results = await Promise.all(
      ["b", "c", "d", "e"].map((name) => join(`${name}@example.com`)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.error?.code === "ALPHA_FULL")).toHaveLength(
      3,
    );
    expect(emails()).toHaveLength(3);
  });

  it("neither counts nor refuses health accounts", async () => {
    expect((await join(HEALTH)).status).toBe(201);
    expect((await join("a@example.com")).status).toBe(201);
    expect((await join("b@example.com")).status).toBe(201);
    expect((await join("health+run2@wazoo.dev")).status).toBe(201);
    expect(await join("c@example.com")).toEqual(FULL);
  });
});

it("gives no health exemption to an address that isn't verified or isn't ours", async () => {
  env.MAX_NEW_ACCOUNTS = "0";
  redeem.mockRejectedValue(new Error("invalid code"));
  expect((await signUps.verify(HEALTH)).error?.code).toBe("INVALID_CODE");
  redeem.mockResolvedValue({});
  for (const email of [
    "health+x@wazoo.dev.example.com",
    "health+x@notwazoo.dev",
    "health@wazoo.dev",
    "xhealth+x@wazoo.dev",
  ]) {
    expect(await signUps.verify(email)).toEqual(FULL);
  }
  expect(emails()).toEqual([OLD]);
});

describe("a deleted account", () => {
  /** Signs up, stores a world if asked, and deletes the account for real. */
  async function comeAndGo(email: string, world?: { deletedDaysAgo?: number }) {
    const { token } = await signUp(email);
    if (world) {
      const days = world.deletedDaysAgo;
      const deleted =
        days === undefined
          ? "NULL"
          : `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${days} days')`;
      run(
        `INSERT INTO worlds (world_id, user_uid, display_name, delete_time) SELECT 'w-' || uid, uid, 'W', ${deleted} FROM users WHERE email = '${email}'`,
      );
    }
    // The confirmation token is only ever emailed, so plant a known one.
    const confirmationToken = "wzdel_test";
    run(
      `INSERT INTO deletion_requests (uid, user_uid, token_hash, expires_at) SELECT 'd-' || uid, uid, '${await sha256Hex(confirmationToken)}', '2999-01-01T00:00:00.000Z' FROM users WHERE email = '${email}'`,
    );
    const body = { confirmationToken };
    const done = await call("/v1/users/me", body, token, "DELETE");
    expect(done.status).toBe(204);
    expect(emails()).not.toContain(email);
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(Response.json({ deletedWorlds: 1, revokedKeys: 0 })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps its place while its worlds are stored, so returning takes another", async () => {
    await comeAndGo("a@example.com", {});
    await comeAndGo("a@example.com", { deletedDaysAgo: 3 });
    expect(await signUp("a@example.com")).toEqual(FULL);
    expect((await signUp(OLD)).status).toBe(201);

    run(
      "UPDATE admin_audit_events SET create_time = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-32 days')",
    );
    expect((await signUp("a@example.com")).status).toBe(201);
  });

  it("gives its place back at once when nothing of it is stored", async () => {
    for (let i = 0; i < 3; i++) await comeAndGo("a@example.com");
    await comeAndGo("a@example.com", { deletedDaysAgo: 40 });
    expect((await signUp("a@example.com")).status).toBe(201);
    expect((await signUp("b@example.com")).status).toBe(201);
    expect(await signUp("c@example.com")).toEqual(FULL);
  });

  it("takes no place if it was not counted", async () => {
    await comeAndGo(OLD, {});
    await comeAndGo(HEALTH, {});
    expect((await signUp("a@example.com")).status).toBe(201);
    expect((await signUp("b@example.com")).status).toBe(201);
  });

  it("counts until it is gone", async () => {
    await signUp("a@example.com");
    await signUp("b@example.com");
    run("UPDATE users SET state = 'deleting' WHERE email = 'a@example.com'");
    expect(await signUp("c@example.com")).toEqual(FULL);
  });
});

it("has no cap when the setting is missing", async () => {
  delete env.MAX_NEW_ACCOUNTS;
  for (const name of ["a", "b", "c", "d"]) {
    expect((await signUp(`${name}@example.com`)).status).toBe(201);
  }
});

it.each([
  ["", "2026-12-01T00:00:00Z"],
  ["twenty", "2026-12-01T00:00:00Z"],
  ["-1", "2026-12-01T00:00:00Z"],
  ["2.5", "2026-12-01T00:00:00Z"],
  ["20", "soon"],
  ["20", undefined],
])(
  "creates no account for the settings %j and %j, and says why in the log",
  async (max, since) => {
    env.MAX_NEW_ACCOUNTS = max;
    env.NEW_ACCOUNTS_SINCE = since;
    expect(await signUp("a@example.com")).toEqual(FULL);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("invalid"));
    expect((await signUp(OLD)).status).toBe(201);
  },
);

it("can read the values that production ships with", () => {
  const toml = readFileSync("wrangler.toml", "utf8");
  const read = (name: string) =>
    new RegExp(`^${name} = "(.*)"$`, "m").exec(toml)?.[1];
  expect(
    newAccountCap({
      ...env,
      MAX_NEW_ACCOUNTS: read("MAX_NEW_ACCOUNTS"),
      NEW_ACCOUNTS_SINCE: read("NEW_ACCOUNTS_SINCE"),
    }),
  ).toEqual({ max: 20, since: "2026-12-22T23:21:27.000Z" });
});
