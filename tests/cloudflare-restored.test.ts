import { afterEach, describe, expect, it, vi } from "vitest";
import { LOOK_MS } from "../src/lib/cloudflare/leave";
import { UNFINISHED } from "../src/lib/cloudflare/store";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

/** The user deletes our database, and restores it after a new sign-in made another. */
describe("a deleted database that the user restored in Cloudflare", () => {
  const s = useSetupHarness();
  const { h } = s;
  afterEach(() => vi.useRealTimers());

  const bound = () =>
    [...s.cloudflare.scripts.values()]
      .at(-1)!
      .metadata.bindings.find((b) => b.name === "DB")!.id;
  const startEmpty = () =>
    h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds: 1 });

  /** Leaves the connection as lost, with a new database. Returns both. */
  const lose = async () => {
    expect((await s.connect()).body.databaseRestored).toBe(false);
    const connection = s.worlds.connections[0]!;
    connection.worlds.push("w_kept");
    const old = {
      ...s.cloudflare.databases[0]!,
      storageId: connection.storageId!,
    };
    s.cloudflare.databases = [];
    expect((await s.connect()).body.error).toMatchObject({
      code: "CLOUDFLARE_DATABASE_LOST",
      message: expect.stringContaining("within 7 days"),
    });
    const [fresh] = s.cloudflare.databases;
    expect(fresh!.name).not.toBe(old.name);
    return { old, fresh: fresh! };
  };

  it.each([
    ["DATABASE_UNREACHABLE", "CLOUDFLARE_DATABASE_UNREACHABLE"],
    ["CONNECTOR_UNREACHABLE", "CLOUDFLARE_WORKER_UNREACHABLE"],
  ])("is named by a recheck when a check finds %s", async (found, code) => {
    await s.connect();
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.checkCode = found;
    s.worlds.handle = async (req, url) =>
      url.pathname.endsWith("/activate")
        ? Response.json(
            { error: { code: "CONNECTOR_UNREACHABLE" } },
            { status: 502 },
          )
        : handle(req, url);
    const recheck = () => h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(await recheck()).toMatchObject({
      status: 502,
      body: { error: { code } },
    });
    s.worlds.handle = handle;
    s.worlds.checkCode = null;
    expect((await recheck()).body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
  });

  it.each(["its old name", "another-name"])(
    "is used again next to the new one, under %s",
    async (name) => {
      const { old, fresh } = await lose();
      // The user needs the ID of the lost one to restore it.
      expect(await s.status()).toMatchObject({
        state: "DATABASE_LOST",
        resources: { databaseId: old.uuid, databaseName: old.name },
      });
      const restored = name === "another-name" ? { ...old, name } : old;
      s.cloudflare.databases = [fresh, restored];
      expect((await s.connect()).body).toMatchObject({
        databaseRestored: true,
        connection: {
          state: "CONNECTED",
          problem: null,
          worldCount: 1,
          resources: {
            databaseId: old.uuid,
            databaseName: restored.name,
            unusedDatabaseNames: [fresh.name],
          },
        },
      });
      expect(bound()).toBe(old.uuid);
      // Nothing was deleted. The unused one is named until the user deletes it.
      expect(s.cloudflare.databases).toEqual([fresh, restored]);
      s.cloudflare.databases = [restored];
      const again = await s.connect();
      expect(again.body.databaseRestored).toBe(false);
      expect(again.body.connection.resources!.unusedDatabaseNames).toEqual([]);
    },
  );

  // Until the trial shows that Cloudflare's undelete keeps the ID, and that no
  // copy can be meant, a user has to restore the one that we know.
  it("is not replaced by a copy", async () => {
    const { old, fresh } = await lose();
    const copy = { ...old, uuid: "copy", name: `${old.name}-copy` };
    s.cloudflare.databases = [fresh, copy];
    const { error } = (await s.connect()).body;
    expect(error.code).toBe("CLOUDFLARE_DATABASE_UNCLEAR");
    expect(error.message).toContain(copy.name);
    const databaseCopies = [{ id: copy.uuid, name: copy.name }];
    expect(error).toMatchObject({ databaseCopies });
    expect(bound()).toBe(fresh.uuid);
    // Kept until it is solved, next to the ID of the one to restore.
    expect(await s.status()).toMatchObject({
      state: "DATABASE_LOST",
      problem: { code: "CLOUDFLARE_DATABASE_UNCLEAR", databaseCopies },
      resources: { databaseId: old.uuid },
    });
    s.cloudflare.databases = [copy, fresh, old];
    const solved = (await s.connect()).body;
    expect(solved.databaseRestored).toBe(true);
    expect(solved.connection.problem).toBeNull();
    expect(bound()).toBe(old.uuid);
  });

  it.each(["deleted", "emptied"])(
    "is not given up while only a copy of it is left, after it was %s",
    async (how) => {
      await s.connect();
      const connection = s.worlds.connections[0]!;
      connection.worlds.push("w_kept");
      const [old] = s.cloudflare.databases;
      const copy = { ...old!, uuid: "copy", name: `${old!.name}-copy` };
      s.cloudflare.databases =
        how === "deleted" ? [copy] : [{ ...old!, storageId: undefined }, copy];
      await s.connect();
      const unclear = {
        state: "DATABASE_LOST",
        problem: {
          code: "CLOUDFLARE_DATABASE_UNCLEAR",
          databaseCopies: [{ id: copy.uuid, name: copy.name }],
        },
        resources: { databaseId: old!.uuid },
      };
      expect(await s.status()).toMatchObject(unclear);
      expect((await startEmpty()).body.error.code).toBe(
        "CLOUDFLARE_LOOK_NEEDED",
      );
      // A failed "check again" changes nothing about it.
      await h.call("POST", `${CLOUDFLARE}/recheck`);
      expect(await s.status()).toMatchObject(unclear);
      expect((await startEmpty()).status).toBe(409);
      expect(connection.worlds).toEqual(["w_kept"]);
    },
  );

  it("is not used when it has no ID or another one", async () => {
    const { old, fresh } = await lose();
    for (const storageId of [undefined, "another"]) {
      s.cloudflare.databases = [fresh, { ...old, storageId }];
      expect((await s.connect()).status).toBe(409);
      expect(bound()).toBe(fresh.uuid);
    }
  });

  it("is not used after the user gave up its worlds", async () => {
    const { old, fresh } = await lose();
    expect((await startEmpty()).body.connection).toMatchObject({
      state: "CONNECTED",
      resources: { databaseId: fresh.uuid, unusedDatabaseNames: [] },
    });
    const { storageId } = s.worlds.connections[0]!;
    s.cloudflare.databases = [{ ...fresh, storageId: storageId! }, old];
    expect((await s.connect()).body.databaseRestored).toBe(false);
    expect(bound()).toBe(fresh.uuid);
  });

  it("is the new one, once its worlds were given up without an answer", async () => {
    const { old } = await lose();
    s.worlds.loseAnswer = true;
    await startEmpty();
    s.worlds.loseAnswer = false;
    // Wazoo waits 2 minutes after an answer that got lost.
    h.run("UPDATE cloudflare_connections SET setup_expire_time = NULL");
    // Now that one gets worlds, and is lost too.
    s.worlds.connections[0]!.worlds.push("w_new");
    const [second] = s.cloudflare.databases;
    expect((await s.status()).resources!.databaseId).toBe(second!.uuid);
    s.cloudflare.databases = [];
    await s.connect();
    expect((await s.status()).resources!.databaseId).toBe(second!.uuid);
    s.cloudflare.databases.push(old, second!);
    const { body } = await s.connect();
    expect(body).toMatchObject({ databaseRestored: true });
    expect(bound()).toBe(second!.uuid);
  });

  it("is looked for again before its worlds are given up", async () => {
    const { old, fresh } = await lose();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + LOOK_MS + 1000 });
    const needed = { error: { code: "CLOUDFLARE_LOOK_NEEDED" } };
    expect((await startEmpty()).body).toMatchObject(needed);
    expect(s.worlds.connections[0]!.worlds).toEqual(["w_kept"]);
    s.cloudflare.databases = [fresh, old];
    expect((await s.connect()).body.databaseRestored).toBe(true);
    expect((await startEmpty()).body.error.code).toBe(
      "CLOUDFLARE_DATABASE_NOT_LOST",
    );
  });

  it("is not lost again while the version from before still answers", async () => {
    const { old, fresh } = await lose();
    s.cloudflare.databases = [fresh, old];
    s.worlds.checkCode = "DATABASE_LOST";
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = (req, url) =>
      url.pathname.endsWith("/activate")
        ? Promise.resolve(
            Response.json(
              { error: { code: "DATABASE_LOST" } },
              { status: 409 },
            ),
          )
        : handle(req, url);
    expect((await s.connect()).body.error.code).toBe(
      "CLOUDFLARE_WORKER_UNREACHABLE",
    );
    expect((await startEmpty()).body.error.code).toBe("CLOUDFLARE_LOOK_NEEDED");
    expect(s.worlds.connections[0]!.worlds).toEqual(["w_kept"]);
  });

  it("wins over a copy, and several copies without it are refused", async () => {
    const { old, fresh } = await lose();
    const copy = { ...old, uuid: "copy", name: `${old.name}-copy` };
    const second = { ...copy, uuid: "copy-2", name: `${old.name}-second` };
    s.cloudflare.databases = [copy, fresh, second];
    const { error } = (await s.connect()).body;
    expect(error.code).toBe("CLOUDFLARE_DATABASE_UNCLEAR");
    expect(error.message).toContain(`${copy.name}, ${second.name}`);
    expect((await startEmpty()).body.error.code).toBe("CLOUDFLARE_LOOK_NEEDED");
    s.cloudflare.databases = [copy, fresh, second, old];
    expect((await s.connect()).body.databaseRestored).toBe(true);
    expect(bound()).toBe(old.uuid);
  });

  it("is not looked for among too many, unless we know its ID", async () => {
    const { old, fresh } = await lose();
    const many = Array.from({ length: 11 }, (_, i) => ({
      ...old,
      storageId: undefined,
      uuid: `u${i}`,
    }));
    s.cloudflare.databases = [...many, fresh];
    expect((await s.connect()).body.error.code).toBe(
      "CLOUDFLARE_TOO_MANY_DATABASES",
    );
    s.cloudflare.databases = [...many, fresh, old];
    expect((await s.connect()).status).toBe(200);
    expect(bound()).toBe(old.uuid);
  });

  it("stays known when only a recheck found it, also under another name", async () => {
    await s.connect();
    const connection = s.worlds.connections[0]!;
    connection.worlds.push("w_kept");
    const old = {
      ...s.cloudflare.databases[0]!,
      storageId: connection.storageId!,
    };
    s.cloudflare.databases = [];
    // Makes a new database, but the Worker keeps the old one.
    s.cloudflare.failure = { on: /PUT .*\/scripts\//, answer: null };
    await s.connect();
    s.cloudflare.databases.push({ ...old, name: "renamed" });
    // Also when it finishes a "start empty" that never gave anything up.
    h.run(`UPDATE cloudflare_connections SET problem = '${UNFINISHED}'`);
    const recheck = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(recheck.body.connection).toMatchObject({
      state: "CONNECTED",
      resources: { databaseId: old.uuid, unusedDatabaseNames: [] },
    });
    // Emptied in place. The record names another one than the Worker has, so only
    // a sign-in can put that right.
    const renamed = s.cloudflare.databases[1]!;
    renamed.storageId = undefined;
    expect((await startEmpty()).body.error.code).toBe("CLOUDFLARE_LOOK_NEEDED");
    expect((await s.connect()).body.error.code).toBe(
      "CLOUDFLARE_DATABASE_LOST",
    );
    const { connection: after } = (await startEmpty()).body;
    expect(after).toMatchObject({
      state: "CONNECTED",
      resources: { databaseId: bound() },
    });
    // The next sign-in keeps the one with the new worlds.
    expect((await s.connect()).status).toBe(200);
    expect(bound()).toBe(after.resources!.databaseId);
  });

  it("does not call a database unused that holds an ID", async () => {
    const { old, fresh } = await lose();
    s.cloudflare.databases = [{ ...fresh, storageId: "another" }, old];
    const { connection } = (await s.connect()).body;
    expect(connection.resources!.unusedDatabaseNames).toEqual([]);
  });

  it.each([
    ["Internal error", 502, "CLOUDFLARE_SETUP_FAILED"],
    ["exceeded D1's daily row read limit", 502, "CLOUDFLARE_ROWS_READ_LIMIT"],
  ])(
    "is not taken for another one after: %s",
    async (message, status, code) => {
      const { old, fresh } = await lose();
      s.cloudflare.databases = [fresh, old];
      const answer = Response.json(
        { success: false, errors: [{ code: 7500, message }] },
        { status: 400 },
      );
      s.cloudflare.failure = { on: /\/query$/, answer };
      expect(await s.connect()).toMatchObject({
        status,
        body: { error: { code } },
      });
      expect((await s.connect()).body.databaseRestored).toBe(true);
    },
  );
});
