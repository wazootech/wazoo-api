import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  ADMIN_TOKEN,
  api,
  TEST_EMAIL,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const WORLD = "w_00000000000000000000009001";

describe("a suspension by the platform", () => {
  const h = useWorldsHarness();

  function read(sql: string) {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    const rows = db.prepare(sql).all();
    db.close();
    return rows.map((row) => Object.values(row)[0]);
  }
  async function call(token: string, method: string, path = "", body?: object) {
    const email =
      token === ADMIN_TOKEN ? `?email=${encodeURIComponent(TEST_EMAIL)}` : "";
    const res = await api(
      `/v1/worlds/${WORLD}${path}${email}`,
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
    return res.status;
  }
  const patch = (token: string, state: string) =>
    call(token, "PATCH", "", { world: { state }, updateMask: "state" });
  const state = () => read("SELECT state FROM worlds")[0];

  beforeEach(() => {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    db.exec(`DELETE FROM worlds; DELETE FROM admin_audit_events;
      INSERT INTO worlds (world_id, user_uid, display_name)
      SELECT '${WORLD}', uid, 'W' FROM users`);
    db.close();
    h.worldsApiMock.mockImplementation((input) =>
      Response.json(
        String(input instanceof Request ? input.url : input).includes(
          "/api-keys",
        )
          ? { keys: [] }
          : { id: WORLD },
      ),
    );
  });

  it("ends only when an admin ends it", async () => {
    expect(await patch(ADMIN_TOKEN, "SUSPENDED")).toBe(200);
    h.worldsApiMock.mockClear();
    expect(await patch(h.sessionToken, "ACTIVE")).toBe(403);
    expect(await patch(h.sessionToken, "SUSPENDED")).toBe(200);
    expect(await patch(h.sessionToken, "ACTIVE")).toBe(403);
    expect(state()).toBe("suspended");

    expect(await patch(ADMIN_TOKEN, "ACTIVE")).toBe(200);
    expect(await patch(h.sessionToken, "SUSPENDED")).toBe(200);
    expect(await patch(h.sessionToken, "ACTIVE")).toBe(200);
    expect(
      read("SELECT action FROM admin_audit_events ORDER BY action"),
    ).toEqual(["worlds.resume", "worlds.suspend"]);
  });

  it("lets the owner delete the world, but not restore it", async () => {
    await patch(ADMIN_TOKEN, "SUSPENDED");
    expect(await call(h.sessionToken, "DELETE")).toBe(200);
    expect(await call(h.sessionToken, "POST", "/undelete")).toBe(403);
    expect(state()).toBe("deleted");

    expect(await call(ADMIN_TOKEN, "POST", "/undelete")).toBe(200);
    expect(await patch(h.sessionToken, "ACTIVE")).toBe(200);
  });

  it("does not hold back an owner who suspended the world", async () => {
    expect(await patch(h.sessionToken, "SUSPENDED")).toBe(200);
    expect(await call(h.sessionToken, "DELETE")).toBe(200);
    expect(await call(h.sessionToken, "POST", "/undelete")).toBe(200);
    expect(read("SELECT action FROM admin_audit_events")).toEqual([]);
  });

  describe("while its owner makes the world active", () => {
    /** The state in worlds-api, and what runs when a call arrives there. */
    let remote: string;
    let calls: string[];
    let during: Partial<Record<string, () => Promise<void>>>;

    beforeEach(() => {
      remote = "active";
      calls = [];
      during = {};
      h.worldsApiMock.mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/api-keys") return Response.json({ keys: [] });
        const action = url.pathname.split("/")[3] ?? String(init?.method ?? "");
        calls.push(action);
        const first = during[action];
        delete during[action];
        await first?.();
        if (action === "suspend") remote = "suspended";
        if (action === "resume" || action === "undelete") remote = "active";
        return Response.json({ id: WORLD, state: remote });
      });
    });
    const suspended = () => {
      expect(remote).toBe("suspended");
      expect(state()).toBe("suspended");
      expect(read("SELECT suspended_by_platform FROM worlds")).toEqual([1]);
    };

    it("holds when the owner's resume comes first", async () => {
      await patch(h.sessionToken, "SUSPENDED");
      during.resume = async () => {
        expect(await patch(ADMIN_TOKEN, "SUSPENDED")).toBe(200);
      };
      expect(await patch(h.sessionToken, "ACTIVE")).toBe(403);
      suspended();
    });

    it("holds when the suspension comes first", async () => {
      during.suspend = async () => {
        expect(await patch(h.sessionToken, "ACTIVE")).toBe(403);
      };
      expect(await patch(ADMIN_TOKEN, "SUSPENDED")).toBe(200);
      expect(calls).toEqual(["suspend"]);
      suspended();
    });

    it("holds when the owner repeats the resume", async () => {
      for (let round = 0; round < 5; round++) {
        await patch(ADMIN_TOKEN, "ACTIVE");
        await Promise.all([
          patch(h.sessionToken, "ACTIVE"),
          patch(h.sessionToken, "ACTIVE"),
          patch(ADMIN_TOKEN, "SUSPENDED"),
          patch(h.sessionToken, "ACTIVE"),
          patch(h.sessionToken, "ACTIVE"),
        ]);
        suspended();
      }
    });

    it("holds when the owner restores the world", async () => {
      await call(h.sessionToken, "DELETE");
      during.undelete = async () => {
        expect(await patch(ADMIN_TOKEN, "SUSPENDED")).toBe(200);
      };
      expect(await call(h.sessionToken, "POST", "/undelete")).toBe(403);
      suspended();
    });

    it("holds when an earlier restore arrives late", async () => {
      await call(h.sessionToken, "DELETE");
      // Between reading the world and claiming the restore, both change it.
      const prepare = h.env.DB.prepare.bind(h.env.DB);
      const spy = vi.spyOn(h.env.DB, "prepare");
      spy.mockImplementation((sql: string) => {
        if (sql.startsWith("UPDATE worlds SET state = 'active'")) {
          spy.mockRestore();
          const db = new DatabaseSync((h.env.DB as TestD1).path);
          db.exec("UPDATE worlds SET suspended_by_platform = 1");
          db.close();
        }
        return prepare(sql);
      });
      expect(await call(h.sessionToken, "POST", "/undelete")).toBe(403);
      expect(calls).not.toContain("undelete");
      expect(state()).toBe("deleted");
      expect(read("SELECT suspended_by_platform FROM worlds")).toEqual([1]);
      expect(await call(ADMIN_TOKEN, "POST", "/undelete")).toBe(200);
      expect(state()).toBe("active");
    });

    it("keeps the state when worlds-api can't resume the world", async () => {
      await patch(h.sessionToken, "SUSPENDED");
      during.resume = () => Promise.reject(new Error("offline"));
      expect(await patch(h.sessionToken, "ACTIVE")).toBe(502);
      expect(state()).toBe("suspended");
    });

    it("stays recorded when worlds-api can't suspend the world", async () => {
      during.suspend = () => Promise.reject(new Error("offline"));
      expect(await patch(ADMIN_TOKEN, "SUSPENDED")).toBe(502);
      expect(await patch(h.sessionToken, "ACTIVE")).toBe(403);
      expect(await patch(ADMIN_TOKEN, "SUSPENDED")).toBe(200);
      suspended();
    });
  });
});
