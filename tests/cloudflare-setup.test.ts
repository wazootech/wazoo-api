import { afterEach, describe, expect, it } from "vitest";
import { SCOPES } from "../src/lib/cloudflare/oauth";
import { ACCOUNT_A, ACCOUNT_B } from "./helpers/cloudflare-fake";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

describe("Cloudflare setup", () => {
  const s = useSetupHarness();
  const { h } = s;
  const worker = () => [...s.cloudflare.scripts.values()].at(-1)!;
  const binding = (name: string) =>
    worker().metadata.bindings.find((b) => b.name === name);

  // However a setup ends, no access is left, and no trace of it.
  afterEach(() => {
    expect(h.signIn.live.size).toBe(0);
    const traces = h.traces();
    for (const token of h.signIn.issued) expect(traces).not.toContain(token);
  });

  it("creates one database, index and Worker, and nothing public but its address", async () => {
    const res = await s.connect();
    expect(res.status).toBe(200);
    const [database] = s.cloudflare.databases;
    const name = database!.name;
    const index = s.worlds.connections[0]!.name;
    // So that a restored database is never in the way of a newer one.
    expect(name).toMatch(new RegExp(`^${index}-[0-9a-f]{8}$`));
    const [workerName] = s.cloudflare.scripts.keys();
    expect(res.body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
      accountId: ACCOUNT_A.id,
      accountName: ACCOUNT_A.name,
      resources: {
        databaseId: database!.uuid,
        databaseName: name,
        unusedDatabaseNames: [],
        workerNames: [workerName],
        indexName: index,
      },
      earlierAccounts: [],
      oldWorkers: [],
      searchByMeaning: true,
      updateAvailable: false,
      databaseBytes: 4096,
      disconnectTime: null,
    });
    expect(worker().metadata.bindings).toEqual([
      { type: "d1", name: "DB", id: database!.uuid },
      { type: "plain_text", name: "KEYS", text: expect.any(String) },
      { type: "vectorize", name: "VECTORS", index_name: index },
    ]);
    expect(worker().metadata.observability).toEqual({ enabled: false });
    expect(worker().subdomain).toEqual({
      enabled: true,
      previews_enabled: false,
    });
    expect(s.cloudflare.indexes.get(index)!.metadata).toEqual([
      "world_id",
      "model_key",
    ]);
    expect(s.worlds.connections[0]!.address).toBe(
      `https://${workerName}.example.workers.dev`,
    );
  });

  it("works without the search index when the user declines it", async () => {
    const res = await s.connect({
      scopes: `${SCOPES.database} ${SCOPES.workers}`,
    });
    expect(res.body.connection).toMatchObject({
      state: "CONNECTED",
      searchByMeaning: false,
      resources: { indexName: null },
    });
    expect(s.cloudflare.indexes.size).toBe(0);
  });

  const steps: [string, RegExp][] = [
    ["asking for the address", /GET .*\/workers\/subdomain/],
    ["creating the database", /POST .*\/d1\/database/],
    ["creating the index", /POST .*\/indexes$/],
    ["preparing the index", /POST .*\/metadata_index\/create/],
    ["uploading the Worker", /PUT .*\/scripts\//],
    ["turning its address on", /POST .*\/scripts\/.*\/subdomain/],
  ];
  for (const after of [false, true]) {
    it.each(steps)(
      `continues without duplicates after failing at %s (done: ${after})`,
      async (_name, on) => {
        s.cloudflare.failure = { on, answer: null, after };
        const failed = await s.connect();
        expect(failed).toMatchObject({
          status: 502,
          body: { error: { code: "CLOUDFLARE_SETUP_FAILED" } },
        });
        expect(await s.status()).toMatchObject({
          state: "SETUP_FAILED",
          problem: { code: "CLOUDFLARE_SETUP_FAILED" },
        });
        expect((await s.connect()).body.connection.state).toBe("CONNECTED");
        expect(s.cloudflare.databases).toHaveLength(1);
        expect(s.cloudflare.indexes.size).toBe(1);
        expect(s.cloudflare.scripts.size).toBe(1);
        const [index] = s.cloudflare.indexes.values();
        expect(index!.metadata).toEqual(["world_id", "model_key"]);
      },
    );
  }

  it.each([
    ["accepts an index that is prepared but not listed yet", 40004, 200],
    ["stops when the index can't be prepared", 40005, 502],
  ])("%s", async (_name, code, status) => {
    await s.connect();
    const [index] = s.cloudflare.indexes.values();
    index!.metadata = [];
    s.cloudflare.failure = {
      on: /POST .*\/metadata_index\/create/,
      answer: Response.json(
        { success: false, errors: [{ code, message: "refused" }] },
        { status: 400 },
      ),
    };
    expect((await s.connect()).status).toBe(status);
    expect(s.cloudflare.failure).toBeNull();
  });

  it("adds what a search filters on to an index from before", async () => {
    await s.connect();
    const [index] = s.cloudflare.indexes.values();
    index!.metadata = ["world_id"];
    expect((await s.connect()).status).toBe(200);
    expect(index!.metadata).toEqual(["world_id", "model_key"]);
  });

  it("never uses a database, index or Worker that it did not create", async () => {
    // Fails before it creates anything, so that the name is known.
    s.cloudflare.subdomain = null;
    expect((await s.connect()).body.error.code).toBe(
      "CLOUDFLARE_SUBDOMAIN_MISSING",
    );
    s.cloudflare.subdomain = "example";
    const { name, keys } = s.worlds.connections[0]!;
    const { workerName } = keys[0]!;
    const taken = { error: { code: "CLOUDFLARE_NAME_TAKEN" } };
    const theirs = {
      uuid: "theirs",
      name,
      created_at: new Date().toISOString(),
    };

    s.cloudflare.databases = [theirs];
    s.cloudflare.indexes.set(name, { description: "theirs", metadata: [] });
    expect((await s.connect()).body).toMatchObject(taken);
    s.cloudflare.indexes.clear();
    const script = { metadata: { main_module: "x", bindings: [] }, code: "x" };
    s.cloudflare.scripts.set(workerName, script);
    expect((await s.connect()).body).toMatchObject(taken);
    expect(s.cloudflare.scripts.get(workerName)).toBe(script);
    expect((await s.status()).resources).toMatchObject({
      workerNames: [],
      indexName: null,
    });

    // A database that only has our name stays as it is, next to ours.
    s.cloudflare.scripts.clear();
    expect((await s.connect()).status).toBe(200);
    expect(s.cloudflare.databases).toEqual([theirs, expect.anything()]);
    expect(binding("DB")!.id).toBe(s.cloudflare.databases[1]!.uuid);
  });

  it("says when the plan allows no more", async () => {
    const message = "You have reached the maximum number of databases";
    s.cloudflare.failure = {
      on: /POST .*\/d1\/database/,
      answer: Response.json(
        { success: false, errors: [{ code: 7406, message }] },
        { status: 400 },
      ),
    };
    expect(await s.connect()).toMatchObject({
      status: 409,
      body: { error: { code: "CLOUDFLARE_LIMIT_REACHED" } },
    });
  });

  it("updates the Worker and replaces its key", async () => {
    await s.connect();
    const before = { keys: binding("KEYS")!.text, id: binding("DB")!.id };
    s.worlds.latestVersion = "0.2.0";
    expect(await s.status()).toMatchObject({ updateAvailable: true });

    expect((await s.connect()).body.connection.updateAvailable).toBe(false);
    expect(worker().code).toContain("0.2.0");
    expect(binding("KEYS")!.text).toBe(before.keys);

    const [old] = s.cloudflare.scripts.keys();
    const res = await s.connect({}, { replaceKey: true });
    expect(res.body.connection.oldWorkers).toEqual([]);
    expect(binding("KEYS")!.text).not.toBe(before.keys);
    expect(binding("DB")!.id).toBe(before.id);
    // Only the new Worker is left, and nothing else was deleted.
    expect(s.cloudflare.scripts.size).toBe(1);
    expect(s.cloudflare.scripts.has(old!)).toBe(false);
    expect(res.body.connection.resources!.workerNames).toEqual([
      ...s.cloudflare.scripts.keys(),
    ]);
    expect(
      s.cloudflare.changes.filter((c) => c.startsWith("DELETE")),
    ).toHaveLength(1);
  });

  it("knows its own database when the user returns to an earlier account", async () => {
    await s.connect();
    const [database] = s.cloudflare.databases;
    const own = async (id: string) => {
      for (const c of s.worlds.connections) c.state = "disconnected";
      return s.connect({ accounts: [{ id, name: id }] });
    };
    // Each account has its own databases.
    s.cloudflare.databases = [];
    const other = (await own(ACCOUNT_B.id)).body.connection;
    expect(other).toMatchObject({
      state: "CONNECTED",
      earlierAccounts: [
        {
          accountId: ACCOUNT_A.id,
          resources: { databaseName: database!.name },
        },
      ],
    });
    s.cloudflare.databases = [database!];
    expect((await own(ACCOUNT_A.id)).body.connection).toMatchObject({
      state: "CONNECTED",
      accountId: ACCOUNT_A.id,
      earlierAccounts: [{ accountId: ACCOUNT_B.id }],
    });
    expect(s.cloudflare.databases).toEqual([database]);
  });

  it("shows a database with something that isn't ours", async () => {
    await s.connect();
    s.worlds.objects = ["trigger_x"];
    expect(await s.status()).toMatchObject({
      state: "DATABASE_CHANGED",
      problem: { code: "CLOUDFLARE_DATABASE_CHANGED" },
      databaseObjects: ["trigger_x"],
    });
  });

  it("lets another account replace one that never worked", async () => {
    s.cloudflare.failure = { on: /PUT .*\/scripts\//, answer: null };
    await s.connect();
    const res = await s.connect({ accounts: [ACCOUNT_B] });
    expect(res.body.connection).toMatchObject({
      state: "CONNECTED",
      accountId: ACCOUNT_B.id,
    });
  });

  it("refuses another account while one is connected", async () => {
    await s.connect();
    expect(await s.connect({ accounts: [ACCOUNT_B] })).toMatchObject({
      status: 409,
      body: { error: { code: "CLOUDFLARE_DISCONNECT_FIRST" } },
    });
    expect(await s.status()).toMatchObject({
      state: "CONNECTED",
      problem: null,
      accountId: ACCOUNT_A.id,
    });
  });

  it("shows what a check finds", async () => {
    await s.connect();
    for (const [found, code] of [
      ["DAILY_LIMIT", "CLOUDFLARE_DAILY_LIMIT"],
      ["CONNECTOR_REFUSED", "CLOUDFLARE_WORKER_REFUSED"],
      ["DATABASE_UNREACHABLE", "CLOUDFLARE_DATABASE_UNREACHABLE"],
      ["CONNECTOR_NEW_CODE", "CLOUDFLARE_CHECK_FAILED"],
    ]) {
      s.worlds.checkCode = found!;
      expect(await s.status()).toMatchObject({
        state: "UNREACHABLE",
        problem: { code },
      });
    }
    s.worlds.down = true;
    expect(await h.call("GET", CLOUDFLARE)).toMatchObject({
      status: 502,
      body: { error: { code: "WORLDS_UNAVAILABLE" } },
    });
    s.worlds.down = false;
  });
});
