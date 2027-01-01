import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { recordDeletion } from "../src/lib/deleted-worlds";
import { NAMES_KEPT_BEFORE } from "../src/lib/privacy-cleanup";
import type { TestD1 } from "./helpers/d1-test-adapter";
import { useWorldsHarness } from "./helpers/worlds-harness";

const HOUR_MS = 60 * 60 * 1000;

describe("what is erased", () => {
  const harness = useWorldsHarness();
  const withDb = <T>(use: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync((harness.env.DB as TestD1).path);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  const h = {
    get env() {
      return harness.env;
    },
    get user() {
      return h.rows<{ uid: string }>("SELECT uid FROM users")[0]!;
    },
    run: (sql: string) => withDb((db) => db.exec(sql)),
    rows: <T>(sql: string) =>
      withDb((db) => db.prepare(sql).all() as unknown as T[]),
  };
  const hourly = () => worker.scheduled({}, h.env);

  beforeEach(() => h.run("DELETE FROM worlds"));

  it("erases the name also when worlds-api corrects its restore time to an earlier one", async () => {
    const world = (id: string) =>
      h.rows<{ world_id: string; update_time: string; purge_status: string }>(
        `SELECT * FROM worlds WHERE world_id = '${id}'`,
      )[0]!;
    const start = Date.parse(NAMES_KEPT_BEFORE);
    const day = 24 * HOUR_MS;
    const correct = async (id: string, expires: number) => {
      h.run(`INSERT INTO worlds (world_id, user_uid, display_name, state, expire_time)
        VALUES ('${id}', '${h.user.uid}', 'Quokka', 'deleted', '2999-01-01T00:00:00.000Z')`);
      const deleteTime = new Date(expires - 30 * day).toISOString();
      const expireTime = new Date(expires).toISOString();
      const dates = { deleteTime, expireTime };
      await recordDeletion(h.env, h.user.uid, world(id), dates);
    };
    await correct("w_over", start - 20 * day);
    await correct("w_soon", start - day);
    const names = () =>
      h
        .rows<{ n: string }>(
          "SELECT display_name AS n FROM worlds ORDER BY world_id",
        )
        .map(({ n }) => n);
    vi.useFakeTimers({ now: start - 2 * day, toFake: ["Date"] });
    await hourly();
    expect(names()).toEqual(["w_over", "Quokka"]);
    vi.setSystemTime(start);
    await hourly();
    vi.useRealTimers();
    expect(names()).toEqual(["w_over", "w_soon"]);
  });

  it("erases the name of a deleted world after its restore time", async () => {
    const add = (id: string, state: string, expire: string) =>
      h.run(`INSERT INTO worlds (world_id, user_uid, display_name, state, expire_time)
        VALUES ('${id}', '${h.user.uid}', 'Quokka', '${state}', '${expire}')`);
    const start = Date.parse(NAMES_KEPT_BEFORE);
    const now = Math.max(Date.now(), start) + 1000;
    add("w_earlier", "deleted", new Date(start - 1).toISOString());
    add("w_expired", "deleted", NAMES_KEPT_BEFORE);
    add("w_waiting", "deleted", new Date(now + HOUR_MS).toISOString());
    add("w_active", "active", NAMES_KEPT_BEFORE);
    vi.useFakeTimers({ now, toFake: ["Date"] });
    await hourly();
    vi.useRealTimers();
    expect(
      h.rows("SELECT world_id, display_name FROM worlds ORDER BY world_id"),
    ).toEqual([
      { world_id: "w_active", display_name: "Quokka" },
      { world_id: "w_earlier", display_name: "Quokka" },
      { world_id: "w_expired", display_name: "w_expired" },
      { world_id: "w_waiting", display_name: "Quokka" },
    ]);
  });
});
