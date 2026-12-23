import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { CATCH_UP, finishGivenUp } from "../src/lib/cloudflare/given-up";
import { ACCOUNT_A } from "./helpers/cloudflare-fake";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

const LOST = ["w_lost1", "w_lost2"];
const UNFINISHED = {
  state: "CONNECTED",
  problem: { code: "CLOUDFLARE_START_EMPTY_UNFINISHED" },
};

describe("the worlds that a user gave up", () => {
  const s = useSetupHarness();
  const { h } = s;
  const startEmpty = (lostWorlds: number) =>
    h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds });
  const listed = () =>
    h
      .rows<{ world_id: string }>(
        "SELECT world_id FROM worlds ORDER BY world_id",
      )
      .map(({ world_id }) => world_id);
  const recorded = () =>
    h.rows<{ problem: string | null }>(
      "SELECT problem FROM cloudflare_connections",
    )[0]!.problem;
  const connection = () => s.worlds.connections[0]!;
  const breakList = () =>
    h.run(
      "CREATE TRIGGER stop BEFORE DELETE ON worlds BEGIN SELECT RAISE(ABORT, 'stop'); END",
    );
  const repairList = () => h.run("DROP TRIGGER stop");

  /** A world in the database that is in use now, or somewhere else. */
  const addWorld = (id: string, place = "CLOUDFLARE", database?: null) => {
    const { storageId } = connection();
    const known = place === "CLOUDFLARE" && database !== null && storageId;
    h.run(
      `INSERT INTO worlds (world_id, user_uid, display_name, storage_location, storage_id) VALUES ('${id}', '${h.user.uid}', 'W', '${place}', ${known ? `'${storageId}'` : "NULL"})`,
    );
  };

  /** A connection whose database was deleted, and one world that is not in it. */
  const loseDatabase = async (emptied = false) => {
    await s.connect();
    connection().worlds.push(...LOST);
    for (const id of LOST) addWorld(id);
    addWorld("w_ours", "WAZOO");
    if (emptied) s.cloudflare.databases[0]!.storageId = undefined;
    else s.cloudflare.databases = [];
    await s.connect();
    expect((await s.status()).state).toBe("DATABASE_LOST");
  };

  it.each([
    ["deleted", false],
    ["emptied", true],
  ])("are removed and confirmed at once when it was %s", async (_, emptied) => {
    await loseDatabase(emptied);
    expect((await startEmpty(2)).body.connection.problem).toBeNull();
    expect((await s.status()).state).toBe("CONNECTED");
    expect(listed()).toEqual(["w_ours"]);
    expect(connection().removed).toEqual([]);
  });

  it("are removed by the hourly check when our database failed", async () => {
    await loseDatabase();
    breakList();
    const res = await startEmpty(2);
    expect(res).toMatchObject({
      status: 200,
      body: { connection: UNFINISHED },
    });
    await finishGivenUp(h.env);
    expect((await s.status()).problem).toMatchObject(UNFINISHED.problem);
    expect(listed()).toHaveLength(3);

    repairList();
    // One made since then stays, as does all that worlds-api doesn't name.
    connection().worlds.push("w_new");
    addWorld("w_new");
    await finishGivenUp(h.env);
    expect(listed()).toEqual(["w_new", "w_ours"]);
    expect(connection().removed).toEqual([]);
    expect(await s.status()).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
  });

  it("are removed when the user repeats it with the new number", async () => {
    await loseDatabase();
    breakList();
    await startEmpty(2);
    repairList();
    expect((await startEmpty(0)).body.connection.problem).toBeNull();
    expect(listed()).toEqual(["w_ours"]);
  });

  it("are removed after a cut-off, whether it was a new sign-in or an update", async () => {
    await loseDatabase();
    breakList();
    await startEmpty(2);
    repairList();
    h.run(
      "UPDATE cloudflare_connections SET setup_id = 'cut', setup_expire_time = '2026-01-01', connect_time = NULL",
    );
    expect((await s.status()).problem).toMatchObject(UNFINISHED.problem);
    await finishGivenUp(h.env);
    expect(listed()).toEqual(["w_ours"]);
    expect((await s.status()).state).toBe("CONNECTED");
  });

  it("are not forgotten after a failed sign-in, an update or a disconnect", async () => {
    await loseDatabase();
    breakList();
    await startEmpty(2);
    s.cloudflare.failure = { on: /PUT .*\/scripts\//, answer: null };
    expect((await s.connect()).status).toBe(502);
    expect((await s.status()).problem).toMatchObject(UNFINISHED.problem);
    expect((await s.connect()).body.connection).toMatchObject(UNFINISHED);
    expect((await h.call("DELETE", CLOUDFLARE)).body.connection).toMatchObject({
      state: "DISCONNECTED",
      problem: UNFINISHED.problem,
    });
    repairList();
    await finishGivenUp(h.env);
    expect(listed()).toEqual(["w_ours"]);
    expect(await s.status()).toMatchObject({
      state: "DISCONNECTED",
      problem: null,
      accountId: ACCOUNT_A.id,
    });
  });

  it("are confirmed later when only that failed", async () => {
    await loseDatabase();
    s.worlds.failConfirm = true;
    expect((await startEmpty(2)).body.connection.problem).toBeNull();
    expect(listed()).toEqual(["w_ours"]);
    expect(connection().removed).toEqual(LOST);
    s.worlds.failConfirm = false;
    await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(connection().removed).toEqual([]);
  });

  it("are removed by the hourly check when the answer was lost", async () => {
    await loseDatabase();
    s.worlds.loseAnswer = true;
    expect((await startEmpty(2)).body.error.code).toBe("WORLDS_UNAVAILABLE");
    await finishGivenUp(h.env);
    // worlds-api may still be busy until the time of this setup is over.
    expect(listed()).toHaveLength(3);
    h.run("UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01'");
    await finishGivenUp(h.env);
    expect(listed()).toEqual(["w_ours"]);
    expect(await s.status()).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
  });

  it("stay when worlds-api refused or never got the request", async () => {
    await loseDatabase();
    expect((await startEmpty(1)).status).toBe(409);
    expect(recorded()).toBe("CLOUDFLARE_DATABASE_LOST");
    expect((await s.status()).state).toBe("DATABASE_LOST");
    s.worlds.down = true;
    expect((await startEmpty(2)).body.error.code).toBe("WORLDS_UNAVAILABLE");
    await finishGivenUp(h.env);
    s.worlds.down = false;
    await finishGivenUp(h.env);
    expect((await s.status()).state).toBe("DATABASE_LOST");
    expect(listed()).toHaveLength(3);
    expect((await startEmpty(2)).body.connection.state).toBe("CONNECTED");
  });

  it("never stop the hourly check, also before the migration", async () => {
    h.run("DROP TABLE cloudflare_connections");
    await expect(finishGivenUp(h.env)).resolves.toBeUndefined();
  });

  it("answers clearly when the answer to a disconnect was lost", async () => {
    await s.connect();
    s.worlds.loseAnswer = true;
    const { body } = await h.call("DELETE", CLOUDFLARE);
    expect(body.error.code).toBe("WORLDS_UNAVAILABLE");
  });

  it("never include a world stored with Wazoo", async () => {
    await loseDatabase();
    connection().worlds.push("w_ours");
    h.run("UPDATE worlds SET storage_id = 'x' WHERE world_id = 'w_ours'");
    expect((await startEmpty(3)).body.connection.state).toBe("CONNECTED");
    expect(listed()).toEqual(["w_ours"]);
    expect(connection().removed).toEqual(["w_ours"]);
    expect(h.logged.join()).toContain('"count":1');
    expect(h.logged.join()).not.toContain("w_ours");
  });

  it("never include a world of a connection that works", async () => {
    await s.connect();
    addWorld("w_works");
    connection().removed = ["w_works"];
    await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect((await s.connect()).body.connection.state).toBe("CONNECTED");
    expect(listed()).toEqual(["w_works"]);
    expect(connection().removed).toEqual(["w_works"]);
  });

  it("never include a world made after starting empty", async () => {
    await loseDatabase();
    s.worlds.failConfirm = true;
    await startEmpty(2);
    s.worlds.failConfirm = false;
    addWorld("w_new");
    connection().removed.push("w_new");
    await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(listed()).toEqual(["w_new", "w_ours"]);
    expect(connection().removed).toEqual(["w_new"]);
  });

  it.each([
    ["confirmation", () => (s.worlds.failConfirm = true), () => {}],
    ["removal", breakList, repairList],
  ])(
    "include newer ones after a failed %s and a new loss",
    async (_, fail, repair) => {
      await loseDatabase();
      fail();
      await startEmpty(2);
      repair();
      s.worlds.failConfirm = false;
      addWorld("w_new");
      connection().worlds.push("w_new");
      s.cloudflare.databases = [];
      await s.connect();
      expect((await s.status()).state).toBe("DATABASE_LOST");
      expect((await startEmpty(1)).body.connection.problem).toBeNull();
      expect(listed()).toEqual(["w_ours"]);
      expect(connection().removed).toEqual([]);
    },
  );

  it("never include one of another account that is still in use", async () => {
    await loseDatabase();
    const other = { ...connection(), id: "con_other", storageId: "other" };
    s.worlds.connections.push({ ...other, state: "disconnected", removed: [] });
    h.run("UPDATE worlds SET storage_id = 'other' WHERE world_id = 'w_lost2'");
    await startEmpty(2);
    expect(listed()).toEqual(["w_lost2", "w_ours"]);
  });

  it("never include a world in use that an unknown connection names", async () => {
    await s.connect();
    addWorld("w_works");
    s.worlds.connections.push({
      ...connection(),
      id: "con_unknown",
      state: "disconnected",
      storageId: "unknown",
      removed: ["w_works"],
    });
    h.run(
      `UPDATE cloudflare_connections SET problem = '${UNFINISHED.problem.code}'`,
    );
    await finishGivenUp(h.env);
    expect(listed()).toEqual(["w_works"]);
  });

  it("never include one that we can't tell the database of", async () => {
    await loseDatabase();
    addWorld("w_unknown", "CLOUDFLARE", null);
    connection().worlds.push("w_unknown");
    expect((await startEmpty(3)).body.connection.problem).toBeNull();
    expect(listed()).toEqual(["w_ours", "w_unknown"]);
    expect(connection().removed).toEqual(["w_unknown"]);
  });

  it("are removed when it failed after worlds-api gave them up", async () => {
    await loseDatabase();
    s.worlds.failClaim = true;
    expect((await startEmpty(2)).status).toBe(502);
    expect(recorded()).toBe(UNFINISHED.problem.code);
    await finishGivenUp(h.env);
    expect(listed()).toEqual(["w_ours"]);
    expect(recorded()).toBe("CLOUDFLARE_DATABASE_LOST");
    s.worlds.failClaim = false;
    expect((await startEmpty(0)).body.connection.problem).toBeNull();
    expect((await s.status()).state).toBe("CONNECTED");
    expect(connection().removed).toEqual([]);
  });

  it("don't delay the hourly check of the database's size", async () => {
    await loseDatabase();
    breakList();
    await startEmpty(2);
    const paths: string[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      paths.push(new URL(url).pathname);
      return new Promise((_, reject) => {
        if (url.endsWith("/database-size")) reject(new Error("no size"));
        init.signal?.addEventListener("abort", () => reject(new Error("late")));
      });
    });
    CATCH_UP.maxMs = 50;
    const run = worker.scheduled({}, { ...h.env, ALERT_EMAIL: "a@b.c" });
    await expect(run).rejects.toThrow();
    expect(paths[0]).toMatch(/database-size$/);
    expect(paths.at(-1)).toMatch(/connections$/);
    expect(recorded()).toBe(UNFINISHED.problem.code);
  }, 3000);

  it("says that connecting is off when worlds-api is not set up", async () => {
    s.worlds.notConfigured = true;
    expect(await s.connect()).toMatchObject({
      status: 503,
      body: {
        error: {
          code: "CLOUDFLARE_NOT_AVAILABLE",
          message: "Connecting Cloudflare is not available right now.",
        },
      },
    });
    expect(s.cloudflare.changes).toEqual([]);
  });
});
