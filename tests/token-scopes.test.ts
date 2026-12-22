import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";

import { createTestD1, type TestD1 } from "./helpers/d1-test-adapter";
import {
  ENV_ADMIN_TOKEN_SCOPES,
  SESSION_DEFAULT_SCOPES,
  TOKEN_DEFAULT_SCOPES,
} from "../src/lib/scopes";

// Must start with wzp_ so requireAuth accepts it before comparing to the
// env admin token.
const ADMIN_TOKEN = "wzp_test-admin-token";
const TEST_EMAIL = "beta-user@example.com";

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

describe("platform token scopes (wazoo-api#13 / wazoo-api#14)", () => {
  let dir: string;
  let env: Bindings;
  let sessionToken: string;
  let readOnlyToken: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-token-scopes-"));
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
        headers: {
          authorization: `Bearer ${ADMIN_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: TEST_EMAIL,
          displayName: "Beta User",
          ageConfirmed: true,
          country: "US",
        }),
      },
      env,
    );
    expect(sessionRes.status).toBe(201);
    const sessionBody = (await sessionRes.json()) as {
      token: string;
      expiresAt: string;
    };
    sessionToken = sessionBody.token;
    expect(sessionToken.startsWith("wzp_")).toBe(true);
    expect(sessionBody.expiresAt).toBeTruthy();

    // Mint a token that lacks users.write (negative control).
    const limitedRes = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ADMIN_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: TEST_EMAIL,
          tokenName: "read-only",
          scope: "users.read",
        }),
      },
      env,
    );
    expect(limitedRes.status).toBe(201);
    readOnlyToken = ((await limitedRes.json()) as { token: string }).token;
  });

  afterAll(() => {
    // Local SQLite-backed D1 adapters may briefly hold file handles on
    // Windows; retry so temp-dir cleanup does not flake.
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

  it("session scopes include users.write; new-token defaults do not", () => {
    expect(SESSION_DEFAULT_SCOPES.split(/\s+/)).toContain("users.write");
    expect(TOKEN_DEFAULT_SCOPES.split(/\s+/)).not.toContain("users.write");
  });

  it("lets the console session token create an API token", async () => {
    const res = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ tokenName: "ci-token", scope: "worlds.read" }),
      },
      env,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      uid: string;
      name: string;
      token: string;
    };
    expect(body.name).toBe("ci-token");
    expect(body.token.startsWith("wzp_")).toBe(true);
  });

  it("lets the console session token revoke an API token", async () => {
    const created = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ tokenName: "revoke-me", scope: "worlds.read" }),
      },
      env,
    );
    expect(created.status).toBe(201);

    const del = await api(
      "/v1/auth/api-tokens/revoke-me",
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${sessionToken}` },
      },
      env,
    );
    expect(del.status).toBe(200);
    expect(((await del.json()) as { token: string }).token).toBe("revoke-me");
  });

  it("still denies create to tokens without users.write", async () => {
    const res = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${readOnlyToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ tokenName: "nope", scope: "worlds.read" }),
      },
      env,
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PERMISSION_DENIED");
  });

  it("still denies revoke to tokens without users.write", async () => {
    const res = await api(
      "/v1/auth/api-tokens/revoke-me",
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${readOnlyToken}` },
      },
      env,
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("PERMISSION_DENIED");
  });

  // wazoo-api#78: worlds.admin was granted but never enforced. It is removed;
  // these assertions keep it from becoming decorative again.
  it("no granted scope set includes the retired worlds.admin scope", () => {
    for (const set of [
      ENV_ADMIN_TOKEN_SCOPES,
      SESSION_DEFAULT_SCOPES,
      TOKEN_DEFAULT_SCOPES,
    ]) {
      expect(set.split(/\s+/)).not.toContain("worlds.admin");
    }
    expect(ENV_ADMIN_TOKEN_SCOPES.split(/\s+/)).toContain("admin");
  });

  it("a token carrying worlds.admin gains no admin privilege", async () => {
    const minted = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ADMIN_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: TEST_EMAIL,
          tokenName: "worlds-admin-legacy",
          scope: "worlds.read worlds.write worlds.admin",
        }),
      },
      env,
    );
    expect(minted.status).toBe(201);
    const legacy = ((await minted.json()) as { token: string }).token;

    const attempt = (token: string) =>
      api(
        "/v1/auth/workos",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: TEST_EMAIL,
            displayName: "Beta User",
            ageConfirmed: true,
            country: "US",
          }),
        },
        env,
      );

    expect((await attempt(legacy)).status).toBe(403);
    // The real admin token is unaffected by the scope-string change.
    expect((await attempt(ADMIN_TOKEN)).status).toBe(201);
  });
});
