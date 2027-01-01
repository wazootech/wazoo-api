import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";

import { createTestD1, type TestD1 } from "./helpers/d1-test-adapter";
import { usageReply } from "./helpers/usage-harness";
import { FakeWorkos, WORKOS_KEY } from "./helpers/workos-fake";

const ADMIN_TOKEN = "wzp_test-admin-token";
const TEST_EMAIL = "delete-me@example.com";
const TEST_WORLD_ID = "w_00000000000000000000000030";

type TestBindings = Bindings & { DB: TestD1 };

function makeBindings(dbPath: string): TestBindings {
  return {
    DB: createTestD1(dbPath),
    WORLDS_API_URL: "http://localhost:9999",
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
    WAZOO_ENV: "test",
    WORKOS_API_KEY: WORKOS_KEY,
  };
}

const executionCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

function api(
  path: string,
  init: RequestInit,
  env: Bindings,
): Promise<Response> {
  return Promise.resolve(app.request(path, init, env, executionCtx));
}

function authHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
}

describe("account deletion and data export (wazoo-api#26)", () => {
  let dir: string;
  let env: Bindings;
  let sessionToken: string;
  let userUid: string;
  let worldsApiFetch: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-deletion-"));
    const dbPath = join(dir, "test.db");
    const client = new DatabaseSync(dbPath);
    client.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
    client.close();
    env = makeBindings(dbPath);

    // Mint a console session token through the real admin-gated endpoint.
    const sessionRes = await api(
      "/v1/auth/workos",
      {
        method: "POST",
        headers: authHeaders(ADMIN_TOKEN),
        body: JSON.stringify({
          email: TEST_EMAIL,
          displayName: "Delete Me",
          ageConfirmed: true,
          country: "US",
        }),
      },
      env,
    );
    expect(sessionRes.status).toBe(201);
    sessionToken = ((await sessionRes.json()) as { token: string }).token;
    expect(sessionToken.startsWith("wzp_")).toBe(true);

    // Look up the minted user's uid.
    const me = await api(
      "/v1/users/me",
      { headers: authHeaders(sessionToken) },
      env,
    );
    userUid = ((await me.json()) as { user: { uid: string } }).user.uid;

    // Seed a world row + usage event so export has data and deletion cascades.
    const seed = new DatabaseSync(dbPath);
    const ts = new Date().toISOString();
    seed
      .prepare(
        "INSERT INTO worlds (world_id, user_uid, display_name, state, create_time, update_time) VALUES (?, ?, ?, 'active', ?, ?)",
      )
      .run(TEST_WORLD_ID, userUid, "Del World", ts, ts);
    seed
      .prepare(
        "INSERT INTO usage_events (uid, user_uid, world_id, metric, quantity, unit, create_time) VALUES (?, ?, ?, 'requests', 5, 'request', ?)",
      )
      .run("u_del_1", userUid, TEST_WORLD_ID, ts);
    seed.close();

    // Stub the worlds-api namespace calls: usage for the export, and delete.
    const workos = new FakeWorkos();
    worldsApiFetch = vi.fn(
      async (input: Request | string, init?: RequestInit) => {
        const req = new Request(input, init);
        return (
          (await workos.answer(req)) ??
          Response.json(
            req.url.includes("/usage")
              ? usageReply([])
              : { deletedWorlds: 1, revokedKeys: 0 },
          )
        );
      },
    );
    vi.stubGlobal("fetch", worldsApiFetch);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    try {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // Best-effort cleanup of the temp directory.
    }
  });

  it("exports the data held on the user", async () => {
    const res = await api(
      "/v1/users/me/export",
      { headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      user: { email: string; country: string; countryGivenAt: string };
      worlds: Array<{ id: string; uid?: unknown; worldId?: unknown }>;
      usageEvents: Array<{ metric: string }>;
      apiTokens: unknown[];
    };
    expect(body.user.email).toBe(TEST_EMAIL);
    expect(body.user.country).toBe("US");
    expect(Date.parse(body.user.countryGivenAt)).not.toBeNaN();
    expect(body.worlds).toHaveLength(1);
    expect(body.worlds[0].id).toBe(TEST_WORLD_ID);
    expect(body.worlds[0].uid).toBeUndefined();
    expect(body.worlds[0].worldId).toBeUndefined();
    expect(body.usageEvents).toHaveLength(1);
    expect(body.usageEvents[0].metric).toBe("requests");
    expect(body.apiTokens.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects delete with an unknown confirmation token", async () => {
    const res = await api(
      "/v1/users/me",
      {
        method: "DELETE",
        headers: authHeaders(sessionToken),
        body: JSON.stringify({ confirmationToken: "wzdel_bogus" }),
      },
      env,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("INVALID_ARGUMENT");
  });

  it("completes the two-step deletion: marks worlds, removes user and cascades", async () => {
    const init = await api(
      "/v1/users/me/deletion",
      { method: "POST", headers: authHeaders(sessionToken) },
      env,
    );
    expect(init.status).toBe(201);

    // The raw confirmation token is never exposed by the API; forge one by
    // hashing a known value the same way the route hashes it, then confirm.
    const { sha256Hex } = await import("../src/lib/crypto");
    const rawToken = "wzdel_test-confirm-token";
    const hash = await sha256Hex(rawToken);

    const client = new DatabaseSync((env.DB as TestD1).path);
    const ts = new Date(Date.now() + 60_000).toISOString();
    client
      .prepare(
        "INSERT INTO deletion_requests (uid, user_uid, token_hash, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run("wzdel_request_2", userUid, hash, ts);
    client.close();

    const del = await api(
      "/v1/users/me",
      {
        method: "DELETE",
        headers: authHeaders(sessionToken),
        body: JSON.stringify({ confirmationToken: rawToken }),
      },
      env,
    );
    expect(del.status).toBe(204);

    // worlds-api was told to mark the user's namespace deleted.
    const worldsCall = worldsApiFetch.mock.calls.find((call) => {
      const req =
        call[0] instanceof Request
          ? call[0]
          : new Request(String(call[0]), call[1]);
      return (
        req.url ===
          `http://localhost:9999/admin/namespaces/${userUid}/delete` &&
        req.method === "POST"
      );
    });
    expect(worldsCall).toBeTruthy();

    // The user row is gone; world mirror + usage events cascaded away.
    const check = new DatabaseSync((env.DB as TestD1).path);
    const userRows = check
      .prepare("SELECT uid FROM users WHERE uid = ?")
      .all(userUid);
    const worldRows = check
      .prepare("SELECT world_id FROM worlds WHERE world_id = ?")
      .all(TEST_WORLD_ID);
    const usageRows = check
      .prepare("SELECT uid FROM usage_events WHERE uid = 'u_del_1'")
      .all();
    const tokenRows = check
      .prepare("SELECT uid FROM platform_api_tokens WHERE user_uid = ?")
      .all(userUid);
    const reqRows = check
      .prepare("SELECT uid FROM deletion_requests WHERE user_uid = ?")
      .all(userUid);
    check.close();
    expect(userRows).toHaveLength(0);
    expect(worldRows).toHaveLength(0);
    expect(usageRows).toHaveLength(0);
    expect(tokenRows).toHaveLength(0);
    expect(reqRows).toHaveLength(0);
  });
});
