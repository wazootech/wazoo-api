import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { TOKEN_DEFAULT_SCOPES } from "../src/lib/scopes";

import { createTestD1, type TestD1 } from "./helpers/d1-test-adapter";

const ADMIN_TOKEN = "wzp_test-admin-token";
const TEST_EMAIL = "billing-user@example.com";

type TestBindings = Bindings & { DB: TestD1 };

function makeBindings(dbPath: string): TestBindings {
  return {
    DB: createTestD1(dbPath),
    WORLDS_API_URL: "http://localhost:9999",
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
    WAZOO_ENV: "test",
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

describe("cancel subscription (wazoo-console#53)", () => {
  let dir: string;
  let env: Bindings;
  let sessionToken: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-billing-cancel-"));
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
          displayName: "Billing User",
          ageConfirmed: true,
          country: "US",
        }),
      },
      env,
    );
    expect(sessionRes.status).toBe(201);
    sessionToken = ((await sessionRes.json()) as { token: string }).token;

    // Look up the user and seed a world with a configured subscription.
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
        "INSERT INTO worlds (world_id, user_uid, display_name, state, stripe_customer_id, stripe_subscription_id, billing_state, create_time, update_time) VALUES (?, ?, ?, 'active', 'cus_test', 'sub_test', 'ACTIVE', ?, ?)",
      )
      .run("w_00000000000000000000000020", userUid, "Billing World", ts, ts);
    seed
      .prepare(
        "INSERT INTO worlds (world_id, user_uid, display_name, state, billing_state, create_time, update_time) VALUES (?, ?, ?, 'active', 'BETA_FREE', ?, ?)",
      )
      .run("w_00000000000000000000000021", userUid, "Free World", ts, ts);
    seed.close();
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

  it("rejects cancel for a world on the free beta tier", async () => {
    const res = await api(
      "/v1/worlds/w_00000000000000000000000021/billing/cancel",
      { method: "POST", headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("FAILED_PRECONDITION");
  });

  it("refuses a token that can only read billing or change worlds", async () => {
    const cancel = "/v1/worlds/w_00000000000000000000000020/billing/cancel";
    const created = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: authHeaders(sessionToken),
        body: JSON.stringify({
          name: "default-scopes",
          scope: TOKEN_DEFAULT_SCOPES,
        }),
      },
      env,
    );
    expect(created.status).toBeLessThan(300);
    const secret = /wzp_[\w-]+/.exec(await created.text())?.[0] ?? "";
    const res = await api(
      cancel,
      { method: "POST", headers: authHeaders(secret) },
      env,
    );
    expect(res.status).toBe(403);
    const billing = await api(
      "/v1/worlds/w_00000000000000000000000020/billing",
      { headers: authHeaders(secret) },
      env,
    );
    const body = (await billing.json()) as {
      billing: { subscriptionConfigured: boolean };
    };
    expect(body.billing.subscriptionConfigured).toBe(true);
  });

  it("cancels a configured subscription without a provider call", async () => {
    // No STRIPE_SECRET_KEY in bindings, so the route skips the provider call
    // and marks the world CANCELLED with the subscription id cleared.
    const res = await api(
      "/v1/worlds/w_00000000000000000000000020/billing/cancel",
      { method: "POST", headers: authHeaders(sessionToken) },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      billing: { state: string; subscriptionConfigured: boolean };
    };
    expect(body.billing.state).toBe("CANCELLED");
    expect(body.billing.subscriptionConfigured).toBe(false);
  });

  it("cancels via Stripe when a secret key is configured", async () => {
    // Reset the world to a configured subscription.
    const client = new DatabaseSync((env.DB as TestD1).path);
    client
      .prepare(
        "UPDATE worlds SET stripe_subscription_id = 'sub_test2', billing_state = 'ACTIVE' WHERE world_id = 'w_00000000000000000000000020'",
      )
      .run();
    client.close();

    const stripeFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "sub_test2", status: "canceled" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", stripeFetch);

    const stripeEnv = { ...env, STRIPE_SECRET_KEY: "sk_test" };
    const res = await Promise.resolve(
      app.request(
        "/v1/worlds/w_00000000000000000000000020/billing/cancel",
        {
          method: "POST",
          headers: authHeaders(sessionToken),
        },
        stripeEnv,
        executionCtx,
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { billing: { state: string } };
    expect(body.billing.state).toBe("CANCELLED");
    expect(stripeFetch).toHaveBeenCalledWith(
      "https://api.stripe.com/v1/subscriptions/sub_test2",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
