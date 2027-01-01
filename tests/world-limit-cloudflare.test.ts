import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/lib/crypto";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  api,
  requestFromCall,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const ONE =
  "Your account can have 1 World. Delete it to make room for another.";
const CONNECT =
  " To have up to 10, connect your own Cloudflare account in the Console, under Settings.";

describe("the world limit names Cloudflare to who can connect it (wazoo-api#248)", () => {
  const h = useWorldsHarness();

  function run(sql: string) {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    db.exec(sql);
    db.close();
  }
  const seed = (n: number, storage = "WAZOO", state = "active") =>
    run(
      `INSERT INTO worlds (world_id, user_uid, display_name, state, storage_location, expire_time)
       SELECT 'w_${String(n).padStart(26, "0")}', uid, 'W', '${state}', '${storage}', '2999-01-01T00:00:00.000Z' FROM users`,
    );
  /** Records a connection, as a sign-in to Cloudflare does. */
  const connected = (disconnectTime = "NULL") =>
    run(
      `INSERT INTO cloudflare_connections (user_uid, account_id, account_name, connect_time, disconnect_time)
       SELECT uid, 'a', 'A', '2026-12-23', ${disconnectTime} FROM users`,
    );

  async function refusal(path = "/v1/worlds") {
    const res = await api(
      path,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ displayName: "New" }),
      },
      h.env,
    );
    const { error, quota } = (await res.json()) as {
      error: { code: string; message: string };
      quota: { reason: string };
    };
    expect(res.status).toBe(429);
    expect(error.code).toBe("RESOURCE_EXHAUSTED");
    expect(quota.reason).toBe("MAX_WORLDS_EXCEEDED");
    return error.message;
  }

  beforeEach(() => {
    run("DELETE FROM worlds; DELETE FROM cloudflare_connections");
    Object.assign(h.env, {
      NEW_ACCOUNT_MAX_WORLDS: "1",
      WORLD_LIMIT_SINCE: "2000-01-01T00:00:00Z",
      CONSOLE_URL: "https://console.wazoo.dev",
      CLOUDFLARE_CONNECT_ENABLED: "true",
      CLOUDFLARE_CONNECT_USERS: undefined,
      CLOUDFLARE_OAUTH_CLIENT_ID: "client",
      CLOUDFLARE_OAUTH_CLIENT_SECRET: "secret",
    });
  });

  it("when connecting is on for everyone", async () => {
    seed(1);
    expect(await refusal()).toBe(ONE + CONNECT);
  });

  it("only for listed users while it is off for others", async () => {
    seed(1);
    h.env.CLOUDFLARE_CONNECT_ENABLED = "false";
    h.env.CLOUDFLARE_CONNECT_USERS = "0".repeat(64);
    expect(await refusal()).toBe(ONE);
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    const user = db.prepare("SELECT uid FROM users").get() as { uid: string };
    db.close();
    h.env.CLOUDFLARE_CONNECT_USERS = await sha256Hex(user.uid);
    expect(await refusal()).toBe(ONE + CONNECT);
  });

  it("not when our Cloudflare client is not set up", async () => {
    seed(1);
    h.env.CLOUDFLARE_OAUTH_CLIENT_SECRET = undefined;
    expect(await refusal()).toBe(ONE);
  });

  it("again after disconnecting", async () => {
    seed(1);
    connected("'2026-12-24'");
    expect(await refusal()).toBe(ONE + CONNECT);
  });

  it("not to an account that is connected already", async () => {
    seed(1);
    connected();
    // worlds-api stores this one with us all the same, so our limit counts.
    expect(await refusal()).toBe(ONE);
  });

  it("not at ten worlds, where connecting makes no room", async () => {
    for (let n = 1; n <= 10; n++) seed(n, "CLOUDFLARE");
    expect(await refusal()).toMatch(
      /^Your account can have 10 Worlds\. Delete one to make room for another\.$/,
    );
  });

  it("not for a restore, which puts the world back with us", async () => {
    seed(1);
    seed(2, "WAZOO", "deleted");
    const path = `/v1/worlds/w_${"2".padStart(26, "0")}/undelete`;
    expect(await refusal(path)).toBe(ONE);
  });

  it("also when another request took the last place meanwhile", async () => {
    const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
    h.worldsApiMock.mockImplementation((input, init) => {
      const { method, url } = requestFromCall(input, init);
      if (method === "POST" && url.endsWith("/worlds")) seed(1);
      return fallback(input, init);
    });
    expect(await refusal()).toBe(ONE + CONNECT);
  });
});
