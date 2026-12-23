import { afterEach, describe, expect, it, vi } from "vitest";
import { LOOK_MS } from "../src/lib/cloudflare/leave";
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

  it("is found when Cloudflare gave it another ID", async () => {
    const { old, fresh } = await lose();
    s.cloudflare.databases = [fresh, { ...old, uuid: "new-id" }];
    expect((await s.connect()).status).toBe(200);
    expect(bound()).toBe("new-id");
  });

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
    const recheck = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(recheck.body.connection).toMatchObject({
      state: "CONNECTED",
      resources: { databaseId: old.uuid, unusedDatabaseNames: [] },
    });
    expect((await s.connect()).status).toBe(200);
    expect(bound()).toBe(old.uuid);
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
