import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";

import { createTestD1, type TestD1 } from "./helpers/d1-test-adapter";

const ADMIN_TOKEN = "wzp_test-admin-token";
const TEST_EMAIL = "quota-user@example.com";

type TestBindings = Bindings & { DB: TestD1 };

function makeBindings(dbPath: string): TestBindings {
  return {
    DB: createTestD1(dbPath),
    WORLDS_API_URL: "http://localhost:9999",
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
    WAZOO_ENV: "test",
    WORLD_LIMIT_SINCE: "2100-01-01T00:00:00Z",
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

interface LimitSummary {
  metric: string;
  quantity: number;
  limitQuantity: number;
  usagePercent: number;
}

interface QuotaSummary {
  state: "OK" | "WARN" | "THROTTLED";
  usagePercent: number;
  limits: LimitSummary[];
}

describe("quota payloads on usage and billing surfaces (wazoo-api#34)", () => {
  let dir: string;
  let env: Bindings;
  let sessionToken: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-quota-payloads-"));
    const dbPath = join(dir, "test.db");
    const client = new DatabaseSync(dbPath);
    client.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
    client.close();
    env = makeBindings(dbPath);

    const sessionRes = await api(
      "/v1/auth/workos",
      {
        method: "POST",
        headers: authHeaders(ADMIN_TOKEN),
        body: JSON.stringify({
          email: TEST_EMAIL,
          displayName: "Quota User",
          ageConfirmed: true,
          country: "US",
        }),
      },
      env,
    );
    expect(sessionRes.status).toBe(201);
    sessionToken = ((await sessionRes.json()) as { token: string }).token;

    const me = await api(
      "/v1/users/me",
      { headers: authHeaders(sessionToken) },
      env,
    );
    const userUid = ((await me.json()) as { user: { uid: string } }).user.uid;

    const seed = new DatabaseSync(dbPath);
    const ts = new Date().toISOString();
    seed
      .prepare(
        "INSERT INTO worlds (world_id, user_uid, display_name, state, billing_state, create_time, update_time) VALUES (?, ?, ?, 'active', 'BETA_FREE', ?, ?)",
      )
      .run("w_00000000000000000000000010", userUid, "Quota World", ts, ts);
    seed
      .prepare(
        "INSERT INTO worlds (world_id, user_uid, display_name, state, billing_state, create_time, update_time) VALUES (?, ?, ?, 'active', 'PAST_DUE', ?, ?)",
      )
      .run("w_00000000000000000000000011", userUid, "Due World", ts, ts);
    seed
      .prepare(
        "INSERT INTO world_limits (world_id, metric, limit_quantity, create_time, update_time) VALUES (?, ?, ?, ?, ?)",
      )
      .run("w_00000000000000000000000010", "SPARQL_QUERIES", 10000, ts, ts);
    const usage = seed.prepare(
      "INSERT INTO usage_events (uid, user_uid, world_id, metric, quantity, unit, create_time) VALUES (?, ?, ?, 'SPARQL_QUERIES', 100, 'count', ?)",
    );
    for (let i = 0; i < 92; i++)
      usage.run(`usage_${i}`, userUid, "w_00000000000000000000000010", ts);
    seed.close();

    // worlds-api has counted nothing for these worlds.
    const none = {
      requests: 0,
      sparqlRuns: 0,
      quadsImported: 0,
      quadsExported: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ total: none, days: [] })),
    );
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

  it("usage response includes per-metric limits with real usage percent", async () => {
    const res = await api(
      "/v1/worlds/w_00000000000000000000000010/usage",
      { headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      usage: { total: Array<{ metric: string; quantity: number }> };
      quota: QuotaSummary;
    };
    expect(body.usage.total).toEqual([
      { metric: "SPARQL_QUERIES", quantity: 9200 },
    ]);
    expect(body.quota.limits).toEqual([
      {
        metric: "SPARQL_QUERIES",
        quantity: 9200,
        limitQuantity: 10000,
        usagePercent: 92,
      },
    ]);
    expect(body.quota.usagePercent).toBe(92);
    expect(body.quota.state).toBe("WARN");
  });

  it("usage response without limits reports an empty, OK quota", async () => {
    const res = await api(
      "/v1/worlds/w_00000000000000000000000011/usage",
      { headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { quota: QuotaSummary };
    expect(body.quota.limits).toEqual([]);
    expect(body.quota.usagePercent).toBe(0);
    expect(body.quota.state).toBe("OK");
  });

  it("billing response includes plan caps and derives paymentRequired from state", async () => {
    const res = await api(
      "/v1/worlds/w_00000000000000000000000010/billing",
      { headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      billing: { paymentRequired: boolean };
      quota: QuotaSummary;
    };
    expect(body.billing.paymentRequired).toBe(false);
    // Two active worlds (w_00000000000000000000000010 + w_00000000000000000000000011) against the 10-world cap.
    expect(body.quota.limits).toContainEqual({
      metric: "MAX_WORLDS",
      quantity: 2,
      limitQuantity: 10,
      usagePercent: 20,
    });
    expect(body.quota.limits).toContainEqual({
      metric: "SPARQL_QUERIES",
      quantity: 9200,
      limitQuantity: 10000,
      usagePercent: 92,
    });
    // The worst limit drives the summary: SPARQL_QUERIES at 92%.
    expect(body.quota.usagePercent).toBe(92);
    expect(body.quota.state).toBe("WARN");
  });

  it("billing paymentRequired is true for a past-due world", async () => {
    const res = await api(
      "/v1/worlds/w_00000000000000000000000011/billing",
      { headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      billing: { paymentRequired: boolean };
    };
    expect(body.billing.paymentRequired).toBe(true);
  });
});
