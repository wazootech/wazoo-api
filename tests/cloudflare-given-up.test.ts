import { describe, expect, it } from "vitest";
import { finishGivenUp } from "../src/lib/cloudflare/given-up";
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
  const connection = () => s.worlds.connections[0]!;
  const breakList = () =>
    h.run(
      "CREATE TRIGGER stop BEFORE DELETE ON worlds BEGIN SELECT RAISE(ABORT, 'stop'); END",
    );
  const repairList = () => h.run("DROP TRIGGER stop");

  /** A connection whose database was deleted, and one world that is not in it. */
  const loseDatabase = async () => {
    await s.connect();
    connection().worlds.push(...LOST);
    for (const id of [...LOST, "w_ours"]) {
      h.run(
        `INSERT INTO worlds (world_id, user_uid, display_name) VALUES ('${id}', '${h.user.uid}', 'W')`,
      );
    }
    s.cloudflare.databases = [];
    await s.connect();
    expect((await s.status()).state).toBe("DATABASE_LOST");
  };

  it("are removed and confirmed at once", async () => {
    await loseDatabase();
    const { body } = await startEmpty(2);
    expect(body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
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
    h.run(
      `INSERT INTO worlds (world_id, user_uid, display_name) VALUES ('w_new', '${h.user.uid}', 'W')`,
    );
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
    expect(h.rows("SELECT problem FROM cloudflare_connections")).toEqual([
      { problem: "CLOUDFLARE_DATABASE_LOST" },
    ]);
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
