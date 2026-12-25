import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  api,
  requestFromCall,
  useWorldsHarness,
} from "./helpers/worlds-harness";

interface Answer {
  status: number;
  world?: { id: string; storageLocation?: string };
  worlds?: { storageLocation?: string }[];
  quota?: { limitQuantity: number };
  error?: { code: string; message: string; retryable?: boolean };
}

describe("where a world is stored (worlds-api#331)", () => {
  const h = useWorldsHarness();

  function run(sql: string) {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    db.exec(sql);
    db.close();
  }
  async function call(
    method: string,
    path: string,
    body?: object,
  ): Promise<Answer> {
    const res = await api(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
      h.env,
    );
    return { ...((await res.json()) as Answer), status: res.status };
  }
  const create = () => call("POST", "/v1/worlds", { displayName: "New" });
  const seed = (id: string, storage: string | null, state = "active") =>
    run(
      `INSERT INTO worlds (world_id, user_uid, display_name, state, storage_location, expire_time)
       SELECT 'w_${id.padStart(26, "0")}', uid, 'W', '${state}', ${storage ? `'${storage}'` : "NULL"}, '2999-01-01T00:00:00.000Z' FROM users`,
    );
  const restore = (id: string) =>
    call("POST", `/v1/worlds/w_${id.padStart(26, "0")}/undelete`);

  /** Makes worlds-api say where it stored a new world. */
  function worldsApiSays(storage: unknown) {
    const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      if (req.url.endsWith("/undelete") || req.method === "PATCH") {
        return Response.json({});
      }
      if (new URL(req.url).pathname.endsWith("/usage")) {
        const none = { requests: 0, sparqlRuns: 0 };
        const total = { ...none, quadsImported: 0, quadsExported: 0 };
        return Response.json({ total, days: [] });
      }
      const res = await fallback(input, init);
      if (!req.url.endsWith("/worlds") || req.method !== "POST") return res;
      const world = (await res.json()) as object;
      return Response.json(
        { ...world, storageLocation: storage },
        { status: 201 },
      );
    });
  }

  beforeEach(() => {
    run("DELETE FROM worlds");
    h.env.NEW_ACCOUNT_MAX_WORLDS = "1";
    h.env.WORLD_LIMIT_SINCE = "2000-01-01T00:00:00Z";
  });

  it.each(["WAZOO", "CLOUDFLARE"])("passes on %s", async (storage) => {
    worldsApiSays(storage);
    const { world } = await create();
    expect(world?.storageLocation).toBe(storage);
    const read = await call("GET", `/v1/worlds/${world?.id}`);
    expect(read.world?.storageLocation).toBe(storage);
    const list = await call("GET", "/v1/worlds");
    expect(list.worlds?.map((w) => w.storageLocation)).toEqual([storage]);
  });

  it.each([undefined, null, "d1-world", 1])(
    "leaves the place out when worlds-api sends %s",
    async (storage) => {
      worldsApiSays(storage);
      const created = await create();
      expect(created.status).toBe(201);
      expect(created.world).not.toHaveProperty("storageLocation");
      expect((await create()).status).toBe(429);
    },
  );

  it("counts only worlds on our storage toward the limit of one", async () => {
    worldsApiSays("WAZOO");
    seed("1", "CLOUDFLARE");
    seed("2", "CLOUDFLARE");
    expect((await create()).status).toBe(201);
    const refused = await create();
    expect(refused.status).toBe(429);
    expect(refused.quota?.limitQuantity).toBe(1);
  });

  it("counts all worlds toward ten", async () => {
    worldsApiSays("WAZOO");
    for (let n = 1; n <= 10; n++) seed(String(n), "CLOUDFLARE");
    const refused = await create();
    expect(refused.status).toBe(429);
    expect(refused.quota?.limitQuantity).toBe(10);
  });

  it.each([true, false])(
    "answers 503 when the database can't be used, retryable: %s",
    async (retryable) => {
      const message = "The connected database can't be used.";
      const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
      h.worldsApiMock.mockImplementation((input, init) => {
        const { url } = requestFromCall(input, init);
        if (!url.endsWith("/worlds")) return fallback(input, init);
        const error = { code: "SERVICE_UNAVAILABLE", message, retryable };
        return Response.json({ error }, { status: 503 });
      });
      expect(await create()).toMatchObject({
        status: 503,
        error: { code: "WORLD_DATABASE_UNAVAILABLE", message, retryable },
      });
      expect((await call("GET", "/v1/worlds")).worlds).toEqual([]);
    },
  );

  describe("for an account that connected its own Cloudflare", () => {
    /** Records the connection as the Platform API does (wazoo-api#247). */
    function connect(disconnected = false) {
      run(`DELETE FROM cloudflare_connections;
           INSERT INTO cloudflare_connections
             (user_uid, account_id, account_name, connect_time, disconnect_time)
           SELECT uid, 'a', 'A', '2026-12-23',
             ${disconnected ? "'2026-12-24'" : "NULL"} FROM users`);
    }
    afterEach(() => run("DELETE FROM cloudflare_connections"));

    it("creates worlds there up to ten, also with the free place used", async () => {
      seed("1", "WAZOO");
      connect();
      worldsApiSays("CLOUDFLARE");
      for (let n = 2; n <= 10; n++) expect((await create()).status).toBe(201);
      const refused = await create();
      expect(refused.status).toBe(429);
      expect(refused.quota?.limitQuantity).toBe(10);
    });

    it("counts by the place that worlds-api chose", async () => {
      seed("1", "WAZOO");
      connect();
      worldsApiSays("WAZOO");
      const refused = await create();
      expect(refused.status).toBe(429);
      expect(refused.quota?.limitQuantity).toBe(1);
    });

    it("has one place on our storage again after disconnecting", async () => {
      seed("1", "CLOUDFLARE");
      connect(true);
      worldsApiSays("WAZOO");
      expect((await create()).status).toBe(201);
      const refused = await create();
      expect(refused.status).toBe(429);
      expect(refused.quota?.limitQuantity).toBe(1);
    });

    it("says which limit refused a restore", async () => {
      seed("1", "WAZOO");
      seed("2", "WAZOO", "deleted");
      connect();
      const refused = await restore("2");
      expect(refused.status).toBe(429);
      expect(refused.quota?.limitQuantity).toBe(1);
    });
  });

  it("restores a world to the place it was in", async () => {
    worldsApiSays("WAZOO");
    seed("1", null);
    seed("2", "CLOUDFLARE", "deleted");
    seed("3", "WAZOO", "deleted");
    expect((await restore("3")).status).toBe(429);
    expect((await restore("2")).world?.storageLocation).toBe("CLOUDFLARE");
    for (let n = 4; n <= 11; n++) seed(String(n), "CLOUDFLARE");
    seed("12", "CLOUDFLARE", "deleted");
    expect((await restore("12")).status).toBe(429);
  });

  describe("the ID of the database that has it", () => {
    const recorded = () => {
      const db = new DatabaseSync((h.env.DB as TestD1).path);
      const rows = db.prepare("SELECT storage_id FROM worlds").all();
      db.close();
      return rows.map((row) => row.storage_id);
    };

    /** Makes worlds-api answer a read with the admin key, and counts the reads. */
    function onRead(answer: (signal: AbortSignal) => unknown) {
      const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
      const reads: (string | null)[] = [];
      h.worldsApiMock.mockImplementation(async (input, init) => {
        const req = requestFromCall(input, init);
        const isRead = req.method === "GET" && /\/worlds\/w_\w+$/.test(req.url);
        if (!isRead) return fallback(input, init);
        reads.push(req.headers.get("authorization"));
        const body = await answer(req.signal);
        return body instanceof Response ? body : Response.json(body);
      });
      return reads;
    }

    it("is recorded once and never shown", async () => {
      const logs = (["log", "warn", "error"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => {}),
      );
      worldsApiSays("CLOUDFLARE");
      onRead(() => ({ storageId: "database-secret" }));
      const created = await create();
      const path = `/v1/worlds/${created.world?.id}`;
      onRead(() => ({ storageId: "database-other" }));
      const world = { displayName: "Renamed" };
      const answers = [
        created,
        await call("GET", path),
        await call("GET", "/v1/worlds"),
        await call("PATCH", path, { world, updateMask: "displayName" }),
        await call("DELETE", path),
        await call("POST", `${path}/undelete`),
        await call("GET", "/v1/users/me/export"),
      ];
      expect(answers.map(({ status }) => status)).toEqual([
        201,
        ...Array(6).fill(200),
      ]);
      expect(recorded()).toEqual(["database-secret"]);
      const shown = JSON.stringify([answers, logs.map((l) => l.mock.calls)]);
      expect(shown).not.toMatch(/database-|storage_?id/i);
      const spec = await (await api("/openapi.json", {}, h.env)).text();
      expect(spec).not.toMatch(/storage_?id/i);
      logs.forEach((log) => log.mockRestore());
    });

    it("is read once, with the admin key", async () => {
      worldsApiSays("CLOUDFLARE");
      const reads = onRead(() => ({ storageId: "database-one" }));
      expect((await create()).status).toBe(201);
      expect(recorded()).toEqual(["database-one"]);
      expect(reads).toEqual(["Bearer test"]);
    });

    it("is not read for a world on our storage", async () => {
      worldsApiSays("WAZOO");
      const reads = onRead(() => ({ storageId: "database-one" }));
      await create();
      expect(recorded()).toEqual([null]);
      expect(reads).toEqual([]);
    });

    it.each([undefined, null, "", 1, {}])(
      "stays empty when worlds-api sends %s",
      async (storageId) => {
        worldsApiSays("CLOUDFLARE");
        onRead(() => ({ storageId }));
        expect((await create()).status).toBe(201);
        expect(recorded()).toEqual([null]);
      },
    );

    it.each([
      ["finds nothing", () => Response.json({ error: {} }, { status: 404 })],
      ["is refused", () => Response.json({ error: {} }, { status: 500 })],
      ["fails", () => Promise.reject(new Error("offline"))],
      [
        "takes too long",
        (signal: AbortSignal) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      ],
    ])("does not stop a create when the read %s", async (_name, answer) => {
      worldsApiSays("CLOUDFLARE");
      onRead(answer);
      expect((await create()).status).toBe(201);
      expect(recorded()).toEqual([null]);
    });
  });
});
