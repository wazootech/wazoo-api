import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runListWorlds } from "../src/lib/mcp-worlds";
import type { TestD1 } from "./helpers/d1-test-adapter";
import { usageReply } from "./helpers/usage-harness";
import {
  api,
  requestFromCall,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const id = (n: number) => `w_${String(9000 + n).padStart(26, "0")}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const CREATED = "2026-12-01T00:00:00.000Z";

interface Dates {
  deleteTime: string;
  expireTime: string;
}
interface Listed extends Partial<Dates> {
  id: string;
  state: string;
}
interface Answer {
  status: number;
  error?: { code: string };
  world?: Listed;
  worlds?: Listed[];
  quota?: { limits: { metric: string; quantity: number }[] };
}

describe("worlds deleted in worlds-api (wazoo-api#279)", () => {
  const h = useWorldsHarness();
  /** What worlds-api has: each world, with its dates if it is deleted. */
  let remote: Map<string, Dates | null>;
  let down: boolean;
  let asked: string[][];
  /** Runs after worlds-api read its answer, and before we get it. */
  let beforeAnswer: () => Promise<unknown> | void;
  /** Runs when a restore arrives, before worlds-api does it. */
  let beforeRestore: () => Promise<unknown> | void;
  /** A deletion ten days ago, with the dates that worlds-api gave it. */
  let first: Dates;

  function withDb<T>(use: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    try {
      return use(db);
    } finally {
      db.close();
    }
  }
  const run = (sql: string) => withDb((db) => db.exec(sql));
  const userUid = () =>
    withDb((db) => db.prepare("SELECT uid FROM users").get() as { uid: string })
      .uid;
  const row = (n: number) =>
    withDb((db) => ({
      ...db
        .prepare(
          "SELECT state, delete_time AS deleteTime, expire_time AS expireTime FROM worlds WHERE world_id = ?",
        )
        .get(id(n)),
    }));

  /** A world with its state here, and its dates in worlds-api if deleted there. */
  function seed(n: number, here: Dates | null, there: Dates | null) {
    remote.set(id(n), there);
    withDb((db) =>
      db
        .prepare(
          `INSERT INTO worlds (world_id, user_uid, display_name, state, delete_time, expire_time, create_time, update_time)
           SELECT ?, uid, 'W', ?, ?, ?, '${CREATED}', '${CREATED}' FROM users`,
        )
        .run(
          id(n),
          here ? "deleted" : "active",
          here?.deleteTime ?? null,
          here?.expireTime ?? null,
        ),
    );
  }

  async function call(
    method: string,
    path: string,
    body?: object,
  ): Promise<Answer> {
    const headers = {
      authorization: `Bearer ${h.sessionToken}`,
      "content-type": "application/json",
    };
    const init = { method, headers, body: body && JSON.stringify(body) };
    const res = await api(path, init, h.env);
    return { ...((await res.json()) as Answer), status: res.status };
  }
  const list = async () =>
    (await call("GET", "/v1/worlds")).worlds?.map((world) => world.id);
  const create = async () =>
    (await call("POST", "/v1/worlds", { displayName: "New" })).status;
  const remove = (n: number) => call("DELETE", `/v1/worlds/${id(n)}`);
  const restore = (n: number) => call("POST", `/v1/worlds/${id(n)}/undelete`);

  const refuse = (status: number, message: string) =>
    Response.json({ error: { code: "NOT_FOUND", message } }, { status });

  beforeEach(() => {
    run("DELETE FROM worlds");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    remote = new Map();
    down = false;
    asked = [];
    beforeAnswer = () => {};
    beforeRestore = () => {};
    first = { deleteTime: at(-10), expireTime: at(20) };
    h.env.NEW_ACCOUNT_MAX_WORLDS = "1";
    h.env.WORLD_LIMIT_SINCE = "2000-01-01T00:00:00Z";
    const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
    h.worldsApiMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { method, url } = requestFromCall(input, init);
        const { pathname, searchParams } = new URL(url);
        if (pathname.endsWith("/deleted-worlds")) {
          if (down) return refuse(500, "down");
          expect(pathname).toContain(`/${userUid()}/`);
          const ids = searchParams.get("worldIds")!.split(",");
          asked.push(ids);
          const worlds = ids.flatMap((id) => {
            const dates = remote.get(id);
            return dates ? [{ id, ...dates }] : [];
          });
          await beforeAnswer();
          return Response.json({ worlds });
        }
        if (pathname.endsWith("/usage")) return Response.json(usageReply([]));
        const [, world = "", action] =
          /^\/worlds\/([^/]+)\/?(.*)$/.exec(pathname) ?? [];
        if (!remote.has(world)) return fallback(input, init);
        if (action === "undelete") {
          await beforeRestore();
          if (!remote.get(world)) return refuse(404, "Deleted world not found");
          remote.set(world, null);
          return Response.json({ id: world, state: "active" });
        }
        if (remote.get(world)) return refuse(404, "World not found");
        if (method === "DELETE") {
          remote.set(world, { deleteTime: at(0), expireTime: at(30) });
          return new Response(null, { status: 204 });
        }
        return Response.json({ id: world, state: "active" });
      },
    );
  });

  it("no longer lists a world that was deleted with its token", async () => {
    seed(1, null, first);
    seed(2, null, null);
    expect(await list()).toEqual([id(2)]);
    expect(row(1)).toEqual({ state: "deleted", ...first });
    expect(row(2)).toMatchObject({ state: "active" });
    await call("GET", `/v1/worlds/${id(2)}`);
    expect(asked.at(-1)).toEqual([id(2)]);
  });

  it("shows it as deleted when asked for it, and in MCP and an export", async () => {
    seed(1, null, first);
    const { world } = await call("GET", `/v1/worlds/${id(1)}`);
    expect(world).toMatchObject({ state: "DELETED", ...first });
    // Reading it again changes nothing.
    const again = await call("GET", `/v1/worlds/${id(1)}`);
    expect(again.world).toEqual(world);

    run("DELETE FROM worlds");
    seed(1, null, first);
    const deps = { env: h.env, userUid: userUid(), waitUntil: () => {} };
    expect(await runListWorlds(deps)).toEqual({ worlds: [] });

    run("DELETE FROM worlds");
    seed(1, null, first);
    seed(2, { ...first, deleteTime: at(-1) }, first);
    const { worlds } = await call("GET", "/v1/users/me/export");
    const { deleteTime } = first;
    expect(worlds).toMatchObject([
      { id: id(1), state: "deleted", deleteTime },
      { id: id(2), state: "deleted", deleteTime },
    ]);
  });

  it("frees its place, and takes one to restore it", async () => {
    seed(1, null, first);
    expect(await create()).toBe(201);
    expect(await create()).toBe(429);
    expect((await restore(1)).status).toBe(429);
    expect(remote.get(id(1))).toEqual(first);

    run("DELETE FROM worlds WHERE state != 'deleted'");
    expect(await restore(1)).toMatchObject({
      status: 200,
      world: { state: "ACTIVE" },
    });
    expect(await create()).toBe(429);
    expect(await list()).toEqual([id(1)]);
  });

  it("does not count it in the billing summary", async () => {
    seed(1, null, first);
    seed(2, null, null);
    const { quota } = await call("GET", `/v1/worlds/${id(2)}/billing`);
    expect(quota?.limits[0]).toMatchObject({ quantity: 1 });
  });

  it("keeps a world listed and its place while worlds-api does not answer", async () => {
    seed(1, null, first);
    down = true;
    expect(await list()).toEqual([id(1)]);
    expect(await create()).toBe(429);
    expect(row(1)).toMatchObject({ state: "active" });
  });

  it("keeps a world that worlds-api does not know", async () => {
    seed(1, null, null);
    remote.clear();
    expect(await list()).toEqual([id(1)]);
  });

  it.each([true, false])(
    "keeps the dates of the first delete, with worlds-api down: %s",
    async (isDown) => {
      seed(1, first, first);
      down = isDown;
      const { status, world } = await remove(1);
      expect(status).toBe(200);
      expect(world).toMatchObject({ state: "DELETED", ...first });
      expect(row(1)).toEqual({ state: "deleted", ...first });
    },
  );

  it("takes the dates of a delete with the world's token", async () => {
    seed(1, null, first);
    expect((await remove(1)).world).toMatchObject(first);
  });

  it("deletes a world, also if worlds-api can't say when", async () => {
    seed(1, null, null);
    seed(2, null, null);
    expect((await remove(1)).world).toMatchObject({
      state: "DELETED",
      ...remote.get(id(1)),
    });
    down = true;
    const { world } = await remove(2);
    expect(world?.state).toBe("DELETED");
    const left = Date.parse(world!.expireTime!) - Date.now();
    expect(Math.round(left / DAY_MS)).toBe(30);
  });

  it("corrects dates that an earlier second delete moved", async () => {
    const moved = { deleteTime: at(-1), expireTime: at(29) };
    seed(1, moved, first);
    const { world } = await call("GET", `/v1/worlds/${id(1)}`);
    expect(world).toMatchObject(first);

    // The data is gone, though the wrong date still allowed a restore.
    seed(2, moved, { deleteTime: at(-40), expireTime: at(-10) });
    expect((await restore(2)).error?.code).toBe("WORLD_RESTORE_EXPIRED");
  });

  it("does not hide a world that is restored while someone lists", async () => {
    seed(1, first, first);
    // This list reads the row in the middle of the restore.
    beforeRestore = async () => {
      expect(await list()).toEqual([id(1)]);
    };
    expect((await restore(1)).status).toBe(200);
    expect(await list()).toEqual([id(1)]);

    // After the restore, a delete with the world's token counts at once.
    remote.set(id(1), first);
    expect(await list()).toEqual([]);
  });

  it("does not hide it either if worlds-api did not answer the restore first", async () => {
    seed(1, null, first);
    down = true;
    beforeRestore = async () => {
      down = false;
      expect(await list()).toEqual([id(1)]);
    };
    expect((await restore(1)).status).toBe(200);
    expect(await list()).toEqual([id(1)]);
  });

  it("still corrects the dates after a restore that failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    seed(1, first, first);
    run(`UPDATE worlds SET update_time = '${at(0)}'`);
    beforeRestore = () => Promise.reject(new Error("offline"));
    expect((await restore(1)).status).toBe(502);
    const other = { deleteTime: at(-12), expireTime: at(18) };
    remote.set(id(1), other);
    const { world } = await call("GET", `/v1/worlds/${id(1)}`);
    expect(world).toMatchObject({ state: "DELETED", ...other });
  });

  it.each([null, "first"])(
    "ignores an answer from before a restore, for a world deleted here: %s",
    async (here) => {
      seed(1, here ? first : null, first);
      let restored: Promise<Answer> | undefined;
      beforeAnswer = async () => {
        beforeAnswer = () => {};
        restored = restore(1);
        await restored;
      };
      await call("GET", `/v1/worlds/${id(1)}`);
      expect((await restored)?.status).toBe(200);
      expect(row(1)).toMatchObject({ state: "active" });
    },
  );

  it("lets a restore that never finished not block a later delete", async () => {
    seed(1, null, first);
    const since = (minutes: number) =>
      run(
        `UPDATE worlds SET purge_status = 'restoring', update_time = '${new Date(Date.now() - minutes * 60_000).toISOString()}'`,
      );
    since(1);
    expect(await list()).toEqual([id(1)]);
    since(6);
    expect(await list()).toEqual([]);
  });

  it("asks once for a list, for at most 100 worlds, and not without any", async () => {
    expect(await list()).toEqual([]);
    expect(asked).toEqual([]);
    for (let n = 1; n <= 101; n++) seed(n, null, n === 1 ? first : null);
    seed(102, first, first);
    expect(await list()).toHaveLength(100);
    expect(asked.map((ids) => ids.length)).toEqual([100, 1]);
  });
});
