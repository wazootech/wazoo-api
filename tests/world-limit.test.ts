import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WORLD_LIMIT_SINCE,
  maxWorldsOf,
  worldLimit,
} from "../src/lib/world-limit";
import type { Bindings } from "../src/env";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  ADMIN_TOKEN,
  api,
  requestFromCall,
  TEST_EMAIL,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const SINCE = "2026-12-01T00:00:00.000Z";
const worldId = (n: number) => `w_${String(9000 + n).padStart(26, "0")}`;

interface Answer {
  status: number;
  error?: { code: string; message: string };
  quota?: {
    state: string;
    usagePercent: number;
    limitQuantity?: number;
    limits?: object[];
  };
}

describe("how many worlds an account can have (wazoo-api#248)", () => {
  const h = useWorldsHarness();

  function run(sql: string) {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    db.exec(sql);
    db.close();
  }
  function worlds() {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    const rows = db
      .prepare(
        "SELECT world_id AS id, state, expire_time AS expires FROM worlds ORDER BY world_id",
      )
      .all();
    db.close();
    return rows.map((row) => ({ ...row }));
  }
  const active = () => worlds().filter((w) => w.state !== "deleted").length;

  const seed = (n: number, state: "active" | "deleted") =>
    run(
      `INSERT INTO worlds (world_id, user_uid, display_name, state, delete_time, expire_time)
       SELECT '${worldId(n)}', uid, 'W', '${state}', ${state === "deleted" ? "'2026-12-20T00:00:00.000Z', '2999-01-01T00:00:00.000Z'" : "NULL, NULL"} FROM users`,
    );
  const joined = (at: string) => run(`UPDATE users SET create_time = '${at}'`);

  async function call(
    method: string,
    path: string,
    body?: object,
    token = h.sessionToken,
  ): Promise<Answer> {
    const res = await api(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
      h.env,
    );
    return { ...((await res.json()) as Answer), status: res.status };
  }
  const create = () => call("POST", "/v1/worlds", { displayName: "New" });
  const restore = (n: number) =>
    call("POST", `/v1/worlds/${worldId(n)}/undelete`);

  /** Answers undelete calls with `reply`, and the rest as the harness does. */
  function onUndelete(reply: () => Response | Promise<Response>) {
    const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
    h.worldsApiMock.mockImplementation((input, init) =>
      requestFromCall(input, init).url.endsWith("/undelete")
        ? reply()
        : fallback(input, init),
    );
  }

  beforeEach(() => {
    run("DELETE FROM worlds");
    h.env.NEW_ACCOUNT_MAX_WORLDS = "1";
    h.env.WORLD_LIMIT_SINCE = SINCE;
    joined("2026-12-01T00:00:00.000Z");
    onUndelete(() => Response.json({}));
  });

  const REFUSED = {
    status: 429,
    error: {
      code: "RESOURCE_EXHAUSTED",
      message:
        "Your account can have 1 World. Delete it to make room for another.",
    },
    quota: {
      state: "THROTTLED",
      reason: "MAX_WORLDS_EXCEEDED",
      usagePercent: 100,
      limitQuantity: 1,
    },
  };

  it("gives a new account one world", async () => {
    expect((await create()).status).toBe(201);
    expect(await create()).toEqual(REFUSED);
    expect(active()).toBe(1);
  });

  it("keeps ten for an account from before", async () => {
    joined("2026-11-30T23:59:59.999Z");
    for (let n = 1; n <= 9; n++) seed(n, "active");
    expect((await create()).status).toBe(201);
    const refused = await create();
    expect(refused.status).toBe(429);
    expect(refused.error?.message).toMatch(/^Your account can have 10 Worlds/);
    expect(refused.quota?.limitQuantity).toBe(10);
  });

  it("admits one of several parallel creates and restores", async () => {
    for (let n = 1; n <= 3; n++) seed(n, "deleted");
    const results = await Promise.all([
      create(),
      restore(1),
      create(),
      restore(2),
      restore(3),
    ]);
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect(results.filter((r) => r.status === 429)).toHaveLength(4);
    expect(active()).toBe(1);
  });

  it("frees the place of a deleted world, and takes one to restore it", async () => {
    seed(1, "deleted");
    expect((await create()).status).toBe(201);
    expect(await restore(1)).toEqual(REFUSED);

    run("DELETE FROM worlds WHERE state != 'deleted'");
    expect((await restore(1)).status).toBe(200);
    expect(await create()).toEqual(REFUSED);
    expect((await restore(1)).error?.code).toBe("FAILED_PRECONDITION");
  });

  it("leaves a world deleted when worlds-api can't restore it", async () => {
    seed(1, "deleted");
    const before = worlds();
    const failures = [
      () => Response.json({ error: {} }, { status: 500 }),
      () => Promise.reject(new Error("offline")),
    ];
    for (const failure of failures) {
      onUndelete(failure);
      expect((await restore(1)).error?.code).toBe("WORLD_UNDELETE_FAILED");
      expect(worlds()).toEqual(before);
    }
  });

  it("lets only an admin token go past the limit, as health:beta does", async () => {
    const asAdmin = (token: string) =>
      call(
        "POST",
        "/v1/worlds",
        { displayName: "Health", ownerEmail: TEST_EMAIL },
        token,
      );
    expect((await asAdmin(ADMIN_TOKEN)).status).toBe(201);
    expect((await asAdmin(ADMIN_TOKEN)).status).toBe(201);
    expect((await asAdmin(h.sessionToken)).status).toBe(429);
  });

  it("does not warn an account about having its one world", async () => {
    seed(1, "active");
    const path = `/v1/worlds/${worldId(1)}/billing`;
    expect((await call("GET", path)).quota).toEqual({
      state: "OK",
      usagePercent: 0,
      limits: [
        {
          metric: "MAX_WORLDS",
          quantity: 1,
          limitQuantity: 1,
          usagePercent: 100,
        },
      ],
    });

    joined("2026-11-01T00:00:00.000Z");
    for (let n = 2; n <= 8; n++) seed(n, "active");
    expect((await call("GET", path)).quota).toMatchObject({
      state: "WARN",
      usagePercent: 80,
    });
  });

  it("falls back to the defaults on invalid settings", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const read = (worlds?: string, since?: string) =>
      worldLimit({
        NEW_ACCOUNT_MAX_WORLDS: worlds,
        WORLD_LIMIT_SINCE: since,
      } as Bindings);
    const fallback = { newAccountWorlds: 1, since: DEFAULT_WORLD_LIMIT_SINCE };
    expect(read()).toEqual(fallback);
    expect(logged).not.toHaveBeenCalled();
    for (const worlds of ["", "0", "-1", "2.5", "11", "many"]) {
      expect(read(worlds)).toEqual(fallback);
    }
    expect(read("3", "soon")).toEqual({ ...fallback, newAccountWorlds: 3 });
    expect(logged).toHaveBeenCalledTimes(7);

    h.env.NEW_ACCOUNT_MAX_WORLDS = "many";
    h.env.WORLD_LIMIT_SINCE = "soon";
    joined("2026-10-01T00:00:00.000Z");
    const user = new DatabaseSync((h.env.DB as TestD1).path);
    const { uid } = user.prepare("SELECT uid FROM users").get() as {
      uid: string;
    };
    user.close();
    expect(await maxWorldsOf({ env: h.env } as never, uid)).toBe(10);
    logged.mockRestore();
  });

  it("ships the defaults in wrangler.toml", () => {
    const toml = readFileSync("wrangler.toml", "utf8");
    const read = (name: string) =>
      new RegExp(`^${name} = "(.*)"$`, "m").exec(toml)?.[1];
    const shipped = {
      NEW_ACCOUNT_MAX_WORLDS: read("NEW_ACCOUNT_MAX_WORLDS"),
      WORLD_LIMIT_SINCE: read("WORLD_LIMIT_SINCE"),
    };
    expect(shipped.WORLD_LIMIT_SINCE).toBeTruthy();
    expect(worldLimit(shipped as Bindings)).toEqual(worldLimit({} as Bindings));
  });
});
