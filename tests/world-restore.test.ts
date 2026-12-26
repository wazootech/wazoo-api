import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  api,
  requestFromCall,
  useWorldsHarness,
} from "./helpers/worlds-harness";

/** An answer of worlds-api with the code NOT_FOUND. */
const json404 = (message: string) => () =>
  Response.json(
    { error: { code: "NOT_FOUND", message, retryable: false } },
    { status: 404 },
  );
const html404 = () =>
  new Response("<html>Not found</html>", {
    status: 404,
    headers: { "content-type": "text/html" },
  });

const id = (n: number) => `w_${String(9000 + n).padStart(26, "0")}`;

describe("the ways back to an active world (wazoo-api#248)", () => {
  const h = useWorldsHarness();
  /** What worlds-api has: the state of each world, and the calls it got. */
  let remote: Record<string, "active" | "deleted">;
  let calls: string[];
  let loseReply: boolean;
  /** Runs when a restore arrives. */
  let beforeRestore: () => Promise<void> | void;
  /** How worlds-api refuses a restore. */
  let refusal: { status: number; error: object } | undefined;
  /** The 404s of worlds-api, for a restore and for a read. */
  let notFound: { restore: () => Response; read: () => Response };

  function run(sql: string) {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    db.exec(sql);
    db.close();
  }
  function read(n: number) {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    const row = db
      .prepare("SELECT state, purge_status FROM worlds WHERE world_id = ?")
      .get(id(n)) as { state: string; purge_status: string };
    db.close();
    return row;
  }
  const stateOf = (n: number) => read(n).state;
  function seed(n: number, state: string, inWorldsApi = state) {
    remote[id(n)] = inWorldsApi === "deleted" ? "deleted" : "active";
    run(
      `INSERT INTO worlds (world_id, user_uid, display_name, state, expire_time)
       SELECT '${id(n)}', uid, 'W', '${state}', '2999-01-01T00:00:00.000Z' FROM users`,
    );
  }
  async function call(method: string, path: string, body?: object) {
    const res = await api(
      `/v1/worlds/${path}`,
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
    const { error } = (await res.json()) as { error?: { code: string } };
    return [res.status, error?.code];
  }
  const restore = (n: number) => call("POST", `${id(n)}/undelete`);
  const patch = (n: number, world: Record<string, string>) =>
    call("PATCH", id(n), { world, updateMask: Object.keys(world).join(",") });

  beforeEach(() => {
    run("DELETE FROM worlds");
    remote = {};
    calls = [];
    loseReply = false;
    beforeRestore = () => {};
    refusal = undefined;
    notFound = {
      restore: json404("Deleted world not found"),
      read: json404("World not found"),
    };
    h.env.NEW_ACCOUNT_MAX_WORLDS = "1";
    h.env.WORLD_LIMIT_SINCE = "2000-01-01T00:00:00Z";
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const { method, url } = requestFromCall(input, init);
      const [, world = "", action = ""] =
        /worlds\/([^/]+)\/?(.*)$/.exec(url) ?? [];
      calls.push(`${method} ${action}`.trim());
      if (action === "undelete") {
        await beforeRestore();
        if (refusal) return Response.json(refusal, { status: refusal.status });
        if (remote[world] !== "deleted") return notFound.restore();
        remote[world] = "active";
        if (loseReply) throw new Error("connection lost");
      } else if (remote[world] !== "active") return notFound.read();
      return Response.json({ id: world, state: remote[world] });
    });
  });

  it.each([
    ["its state", { state: "ACTIVE" }],
    ["its state to suspended", { state: "SUSPENDED" }],
    ["its name", { displayName: "Renamed" }],
  ])("refuses to change %s while a world is deleted", async (_what, world) => {
    seed(1, "deleted", "active");
    expect(await patch(1, world as Record<string, string>)).toEqual([
      400,
      "FAILED_PRECONDITION",
    ]);
    expect(stateOf(1)).toBe("deleted");
    expect(calls).toEqual([]);
  });

  it("counts a suspended world, so resuming needs no other place", async () => {
    seed(1, "suspended");
    seed(2, "deleted");
    expect(await restore(2)).toEqual([429, "RESOURCE_EXHAUSTED"]);
    expect(await patch(1, { state: "ACTIVE" })).toEqual([200, undefined]);
    expect(await restore(2)).toEqual([429, "RESOURCE_EXHAUSTED"]);
  });

  it("leaves a world deleted that was deleted while it was resumed", async () => {
    seed(1, "suspended");
    const answer = h.worldsApiMock.getMockImplementation() as typeof fetch;
    h.worldsApiMock.mockImplementation((input, init) => {
      run("UPDATE worlds SET state = 'deleted'");
      return answer(input, init);
    });
    expect(await patch(1, { state: "ACTIVE" })).toEqual([
      400,
      "FAILED_PRECONDITION",
    ]);
    expect(stateOf(1)).toBe("deleted");
  });

  /** The statement that marks a world active here before its restore. */
  const hold = "SET purge_status = ?, update_time = ?";
  /** Runs `change` just before the first statement that contains `sql`. */
  function before(sql: string, change: () => void) {
    const d1 = h.env.DB as TestD1;
    const prepare = d1.prepare.bind(d1);
    const spy = vi.spyOn(d1, "prepare").mockImplementation((text) => {
      if (text.includes(sql)) {
        spy.mockRestore();
        change();
      }
      return prepare(text);
    });
  }

  it("counts a restore of a world that is recorded as deleted just before it", async () => {
    const record = () =>
      run(
        `UPDATE worlds SET state = 'deleted', purge_status = 'pending', update_time = '2026-12-26T00:00:00.000Z' WHERE world_id = '${id(1)}'`,
      );
    seed(1, "active", "deleted");
    before(hold, record);
    expect(await restore(1)).toEqual([200, undefined]);
    expect(stateOf(1)).toBe("active");

    // Its place was free, and someone took it.
    run("DELETE FROM worlds");
    seed(1, "active", "deleted");
    before(hold, () => {
      record();
      seed(2, "active");
    });
    expect(await restore(1)).toEqual([429, "RESOURCE_EXHAUSTED"]);
    expect(remote[id(1)]).toBe("deleted");
  });

  it("asks to try again when the world changed otherwise", async () => {
    seed(1, "active", "deleted");
    before(hold, () =>
      run("UPDATE worlds SET update_time = '2026-12-26T00:00:00.000Z'"),
    );
    expect(await restore(1)).toEqual([409, "WORLD_BUSY"]);
    expect(remote[id(1)]).toBe("deleted");
  });

  it("refuses a delete or a second restore while a restore runs", async () => {
    seed(1, "deleted");
    const busy = [409, "WORLD_BUSY"];
    beforeRestore = async () => {
      expect(await call("DELETE", id(1))).toEqual(busy);
      expect(await restore(1)).toEqual(busy);
    };
    expect(await restore(1)).toEqual([200, undefined]);
    expect(calls.filter((c) => /DELETE|undelete/.test(c))).toHaveLength(1);
    expect(await call("DELETE", id(1))).toEqual([200, undefined]);
    expect(stateOf(1)).toBe("deleted");
  });

  it("says so when a restore starts during a delete", async () => {
    seed(1, "active");
    before("SELECT world_id, state", () =>
      run(
        `UPDATE worlds SET purge_status = 'restoring', update_time = '${new Date().toISOString()}'`,
      ),
    );
    expect(await call("DELETE", id(1))).toEqual([409, "WORLD_BUSY"]);
  });

  it.each([
    [200, "active"],
    [502, "deleted"],
  ])(
    "ends a restore of a world renamed meanwhile: %s",
    async (status, state) => {
      seed(1, "deleted");
      if (status === 502) refusal = { status: 500, error: {} };
      beforeRestore = () => run("UPDATE worlds SET update_time = '2999'");
      expect((await restore(1))[0]).toBe(status);
      expect(read(1)).toEqual({ state, purge_status: "none" });
    },
  );

  it("keeps a suspension that arrives while a restore fails", async () => {
    seed(1, "deleted");
    refusal = { status: 500, error: { code: "INTERNAL" } };
    beforeRestore = () => run("UPDATE worlds SET state = 'suspended'");
    expect((await restore(1))[0]).toBe(502);
    expect(read(1)).toEqual({ state: "suspended", purge_status: "none" });
  });

  it("restores a world when the reply of worlds-api was lost", async () => {
    seed(1, "deleted");
    loseReply = true;
    expect(await restore(1)).toEqual([200, undefined]);
    expect(stateOf(1)).toBe("active");
  });

  it("restores a world that worlds-api restored before", async () => {
    seed(1, "deleted", "active");
    expect(await restore(1)).toEqual([200, undefined]);
    expect(stateOf(1)).toBe("active");
  });

  it("restores a world that was deleted with its own key", async () => {
    seed(1, "active", "deleted");
    expect(await restore(1)).toEqual([200, undefined]);
    expect(remote[id(1)]).toBe("active");
    expect(await restore(1)).toEqual([400, "FAILED_PRECONDITION"]);
  });

  const message = "Reconnect the same account to use the world.";
  const ours = "Your World was not restored. Try again in a moment.";
  it.each([
    [
      409,
      { code: "WORLD_RESTORE_BLOCKED", message, retryable: false },
      409,
      { code: "WORLD_RESTORE_BLOCKED", message },
    ],
    ...[true, false].map((retryable) => [
      503,
      { code: "SERVICE_UNAVAILABLE", message, retryable },
      503,
      { code: "WORLD_DATABASE_UNAVAILABLE", message, retryable },
    ]),
    // Not about this world, or not known: these stay a failure of ours.
    [409, { code: "OTHER", message }, 502, { code: "WORLD_UNDELETE_FAILED" }],
    [403, { code: "FORBIDDEN", message }, 502, { message: ours }],
    [500, { code: "INTERNAL", message }, 502, { message: ours }],
  ] as [number, object, number, object][])(
    "answers a restore that worlds-api refuses with %s %o",
    async (status, error, expected, shown) => {
      refusal = { status, error };
      for (const state of ["deleted", "active"]) {
        run("DELETE FROM worlds");
        seed(1, state, "deleted");
        const res = await api(
          `/v1/worlds/${id(1)}/undelete`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${h.sessionToken}` },
          },
          h.env,
        );
        expect(res.status).toBe(expected);
        expect(await res.json()).toMatchObject({ error: shown });
        expect(stateOf(1)).toBe(state);
      }
    },
  );

  it.each(["deleted", "active"])(
    "says that a world is gone when worlds-api has none, while it is %s here",
    async (state) => {
      seed(1, state);
      delete remote[id(1)];
      expect(await restore(1)).toEqual([410, "WORLD_GONE"]);
      expect(stateOf(1)).toBe(state);
    },
  );

  it.each([
    ["an unknown route", "restore", json404("Not found")],
    ["an unknown route", "read", json404("Not found")],
    ["an HTML page", "restore", html404],
    ["an HTML page", "read", html404],
    ["an empty answer", "restore", () => new Response(null, { status: 404 })],
    ["an empty answer", "read", () => new Response(null, { status: 404 })],
  ] as const)(
    "does not call a world gone after %s for the %s",
    async (_what, call, answer) => {
      seed(1, "deleted");
      delete remote[id(1)];
      notFound[call] = answer;
      expect(await restore(1)).toEqual([502, "WORLD_UNDELETE_FAILED"]);
      expect(stateOf(1)).toBe("deleted");
    },
  );

  it("logs a network error and does not show it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.worldsApiMock.mockRejectedValue(new Error("connect 10.0.0.1 refused"));
    seed(1, "deleted");
    const res = await api(
      `/v1/worlds/${id(1)}/undelete`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${h.sessionToken}` },
      },
      h.env,
    );
    expect(await res.json()).toEqual({
      error: { code: "WORLD_UNDELETE_FAILED", message: ours },
    });
    expect(JSON.stringify(log.mock.calls)).toContain("10.0.0.1");
    log.mockRestore();
  });
});
