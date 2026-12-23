import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { runHourlyJobs } from "../src/lib/hourly-jobs";
import { REPEAT, repeatSuspensions } from "../src/lib/repeat-suspensions";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  ADMIN_TOKEN,
  api,
  TEST_EMAIL,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const WORLD = "w_00000000000000000000009001";
const idOf = (n: number) => WORLD.slice(0, -2) + String(n).padStart(2, "0");

describe("repeating the platform's suspensions", () => {
  const h = useWorldsHarness();
  /** The states in worlds-api, the calls, and what runs before and after one. */
  let remote: Map<string, string>;
  let calls: string[];
  /** The call that gets no answer. */
  let hanging: string | undefined;
  let before: Partial<Record<string, () => Promise<unknown>>>;
  let after: Partial<Record<string, () => Promise<unknown>>>;

  function sql(text: string): Record<string, unknown>[] {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    const rows = db.prepare(text).all();
    db.close();
    return rows;
  }
  /** Adds a world that is active in worlds-api. */
  function add(id: string, state: string, byPlatform: number) {
    sql(`INSERT INTO worlds (world_id, user_uid, display_name, state, suspended_by_platform)
         SELECT '${id}', uid, 'W', '${state}', ${byPlatform} FROM users`);
    remote.set(id, "active");
  }
  const local = () =>
    Object.values(
      sql("SELECT state, suspended_by_platform FROM worlds")[0] ?? {},
    );
  const asAdmin = async (state: string) => {
    const path = `/v1/worlds/${WORLD}?email=${encodeURIComponent(TEST_EMAIL)}`;
    const headers = {
      authorization: `Bearer ${ADMIN_TOKEN}`,
      "content-type": "application/json",
    };
    const body = JSON.stringify({ world: { state }, updateMask: "state" });
    return (await api(path, { method: "PATCH", headers, body }, h.env)).status;
  };

  beforeEach(() => {
    vi.spyOn(console, "error")
      .mockReset()
      .mockImplementation(() => {});
    sql("DELETE FROM worlds");
    remote = new Map();
    calls = [];
    hanging = undefined;
    before = {};
    after = {};
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/api-keys") return Response.json({ keys: [] });
      if (url.pathname.startsWith("/admin/")) throw new Error("size unknown");
      const [, , id = "", action = String(init?.method ?? "GET")] =
        url.pathname.split("/");
      calls.push(action);
      if (hanging === action && input instanceof Request) {
        const { signal } = input;
        await new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      }
      if (!remote.has(id)) return Response.json({ error: {} }, { status: 404 });
      const run = async (hooks: typeof before) => {
        const hook = hooks[action];
        delete hooks[action];
        await hook?.();
      };
      await run(before);
      if (action === "suspend") remote.set(id, "suspended");
      if (action === "resume") remote.set(id, "active");
      const state = remote.get(id);
      await run(after);
      return Response.json({ id, state });
    });
  });

  it("does nothing when the platform suspended no world", async () => {
    add(idOf(1), "active", 0);
    add(idOf(2), "suspended", 0);
    add(idOf(3), "deleted", 1);
    await repeatSuspensions(h.env);
    expect(calls).toEqual([]);
  });

  it("suspends a world that is still active in worlds-api, once", async () => {
    add(WORLD, "suspended", 1);
    await repeatSuspensions(h.env);
    await repeatSuspensions(h.env);
    expect(remote.get(WORLD)).toBe("suspended");
    expect(calls).toEqual(["GET", "suspend", "GET"]);
  });

  it("repeats a suspension that worlds-api did not answer", async () => {
    add(WORLD, "active", 0);
    before.suspend = () => Promise.reject(new Error("offline"));
    expect(await asAdmin("SUSPENDED")).toBe(502);
    expect(remote.get(WORLD)).toBe("active");
    await repeatSuspensions(h.env);
    expect(remote.get(WORLD)).toBe("suspended");
  });

  it.each([
    ["before", "GET"],
    ["after", "GET"],
    ["before", "suspend"],
    ["after", "suspend"],
  ])("lets an admin's resume win %s its %s", async (when, action) => {
    add(WORLD, "suspended", 1);
    (when === "before" ? before : after)[action] = async () =>
      expect(await asAdmin("ACTIVE")).toBe(200);
    await repeatSuspensions(h.env);
    expect(remote.get(WORLD)).toBe("active");
    expect(local()).toEqual(["active", 0]);
  });

  it.each(["before", "after"])(
    "does not undo a resume when it runs %s the call to worlds-api",
    async (when) => {
      add(WORLD, "suspended", 1);
      (when === "before" ? before : after).resume = () =>
        repeatSuspensions(h.env);
      expect(await asAdmin("ACTIVE")).toBe(200);
      expect(remote.get(WORLD)).toBe("active");
      expect(local()).toEqual(["active", 0]);
    },
  );

  it("keeps the suspension when worlds-api can't resume the world", async () => {
    add(WORLD, "suspended", 1);
    before.resume = () => Promise.reject(new Error("offline"));
    expect(await asAdmin("ACTIVE")).toBe(502);
    expect(local()).toEqual(["suspended", 1]);
  });

  it("looks at a limited number of worlds, whatever one of them does", async () => {
    for (let n = 1; n <= REPEAT.worlds + 5; n++) add(idOf(n), "suspended", 1);
    before.suspend = () => Promise.reject(new Error("offline"));
    await expect(repeatSuspensions(h.env)).rejects.toThrow("1 suspensions");
    const suspended = [...remote.values()].filter((s) => s === "suspended");
    expect(suspended).toHaveLength(REPEAT.worlds - 1);
  });

  it.each([1, 2])(
    "resumes a world again when that fails, %s times",
    async (failures) => {
      add(WORLD, "suspended", 1);
      const offline = () => Promise.reject(new Error("offline"));
      before.suspend = async () => {
        expect(await asAdmin("ACTIVE")).toBe(200);
        // The job's own resume, and with 2 also its second try.
        before.resume = async () => {
          if (failures === 2) before.resume = offline;
          return offline();
        };
      };
      const run = repeatSuspensions(h.env);
      if (failures === 1) await run;
      else await expect(run).rejects.toThrow("1 suspensions");
      expect(remote.get(WORLD)).toBe(failures === 1 ? "active" : "suspended");
      expect(vi.mocked(console.error).mock.calls).toEqual(
        failures === 1
          ? []
          : [[expect.stringMatching(/resume it again/), expect.anything()]],
      );
    },
  );

  it("resumes a world when its suspend fails after it arrived", async () => {
    add(WORLD, "suspended", 1);
    after.suspend = async () => {
      expect(await asAdmin("ACTIVE")).toBe(200);
      remote.set(WORLD, "suspended");
      throw new Error("offline");
    };
    await repeatSuspensions(h.env);
    expect(remote.get(WORLD)).toBe("active");
  });

  it("skips a world that worlds-api does not have", async () => {
    add(WORLD, "suspended", 1);
    remote.clear();
    await repeatSuspensions(h.env);
    expect(calls).toEqual(["GET"]);
  });

  it.each(["GET", "suspend"])("ends a %s without an answer", async (call) => {
    vi.spyOn(AbortSignal, "timeout").mockImplementationOnce(() => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(new Error("too late")), 50);
      return limit.signal;
    });
    add(idOf(1), "suspended", 1);
    add(idOf(2), "suspended", 1);
    hanging = call;
    await expect(repeatSuspensions(h.env)).rejects.toThrow("1 suspensions");
    expect(calls.filter((one) => one === call)).toHaveLength(1);
  });

  it("runs although the check of the database's size fails", async () => {
    add(WORLD, "suspended", 1);
    const env = { ...h.env, ALERT_EMAIL: "a@b.c" };
    await Promise.resolve(worker.scheduled({}, env)).catch(() => {});
    expect(remote.get(WORLD)).toBe("suspended");
  });

  it("runs every hourly job and reports what failed", async () => {
    const job = vi.fn(async () => {});
    const fail = (message: string) => () => Promise.reject(new Error(message));
    await expect(runHourlyJobs(h.env, [fail("a"), job])).rejects.toThrow("a");
    await expect(
      runHourlyJobs(h.env, [fail("a"), job, fail("b")]),
    ).rejects.toThrow("Hourly jobs failed");
    await runHourlyJobs(h.env, [job]);
    expect(job).toHaveBeenCalledTimes(3);
  });
});
