import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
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
});
