import { describe, expect, it } from "vitest";
import { ACCESS } from "../src/lib/cloudflare/access";
import { ACCOUNT_A, ACCOUNT_B, reply } from "./helpers/cloudflare-fake";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";
import { usageReply } from "./helpers/usage-harness";

const WORLDS = ["w_00000000000000000000000001", "w_00000000000000000000000002"];

describe("leaving a Cloudflare connection", () => {
  const s = useSetupHarness();
  const { h } = s;
  const disconnect = () => h.call("DELETE", CLOUDFLARE);
  const startEmpty = (lostWorlds: number) =>
    h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds });
  const actions = () =>
    h
      .rows<{ action: string }>("SELECT action FROM admin_audit_events")
      .map(({ action }) => action)
      .filter((action) => action.startsWith("cloudflare."));

  /** Stores worlds in the connection, and one more in our own database. */
  const addWorlds = () => {
    s.worlds.connections[0]!.worlds.push(...WORLDS);
    for (const id of [...WORLDS, "w_ours"]) {
      h.run(
        `INSERT INTO worlds (world_id, user_uid, display_name, storage_location, storage_id) VALUES ('${id}', '${h.user.uid}', 'W', 'CLOUDFLARE', '${s.worlds.connections[0]!.storageId}')`,
      );
    }
  };
  const listed = () =>
    h.rows<{ world_id: string }>("SELECT world_id FROM worlds");

  it("deletes our key and nothing in the user's account", async () => {
    await s.connect();
    addWorlds();
    const calls = [
      s.cloudflare.databases.length,
      s.cloudflare.indexes.size,
      s.cloudflare.scripts.size,
    ];
    const res = await disconnect();
    expect(res.body.connection).toMatchObject({
      state: "DISCONNECTED",
      worldCount: 2,
      accountName: ACCOUNT_A.name,
      resources: { workerNames: [expect.any(String)] },
    });
    expect(s.worlds.connections[0]!.keys).toEqual([]);
    expect(calls).toEqual([1, 1, 1]);
    expect(listed()).toHaveLength(3);

    const { disconnectTime } = res.body.connection;
    const again = await disconnect();
    expect(again.body.connection).toMatchObject({ disconnectTime });
    expect(actions()).toEqual(["cloudflare.connect", "cloudflare.disconnect"]);
  });

  it("is safe to call without a connection, and works without our client", async () => {
    expect((await disconnect()).body.connection.state).toBe("NOT_CONNECTED");
    await s.connect();
    h.env.CLOUDFLARE_OAUTH_CLIENT_ID = undefined;
    expect((await disconnect()).body.connection.state).toBe("DISCONNECTED");
  });

  it("reconnects the same account with a new key and the same database", async () => {
    await s.connect();
    addWorlds();
    const [database] = s.cloudflare.databases;
    await disconnect();
    expect((await s.connect()).body.connection).toMatchObject({
      state: "CONNECTED",
      worldCount: 2,
      disconnectTime: null,
      // It still accepted the key from before.
      oldWorkers: [],
    });
    expect(s.cloudflare.databases).toEqual([database]);
    expect(s.cloudflare.scripts.size).toBe(1);
  });

  it("refuses another account while worlds are stored in the earlier one", async () => {
    await s.connect();
    addWorlds();
    await disconnect();
    const other = { accounts: [ACCOUNT_B] };
    expect(await s.connect(other)).toMatchObject({
      status: 409,
      body: { error: { code: "CLOUDFLARE_ACCOUNT_MISMATCH" } },
    });
    expect(await s.status()).toMatchObject({
      state: "DISCONNECTED",
      problem: null,
      accountId: ACCOUNT_A.id,
    });
    s.worlds.connections[0]!.worlds = [];
    expect((await s.connect(other)).body.connection).toMatchObject({
      state: "CONNECTED",
      accountId: ACCOUNT_B.id,
      worldCount: 0,
    });
    expect(s.cloudflare.databases).toHaveLength(2);
  });

  it("keeps lost worlds until the user confirms starting empty", async () => {
    await s.connect();
    addWorlds();
    expect((await startEmpty(2)).body.error.code).toBe(
      "CLOUDFLARE_DATABASE_NOT_LOST",
    );
    s.cloudflare.databases = [];
    const lost = { code: "CLOUDFLARE_DATABASE_LOST" };
    expect(await s.connect()).toMatchObject({
      status: 409,
      body: { error: lost },
    });
    expect(await s.status()).toMatchObject({
      state: "DATABASE_LOST",
      problem: lost,
      worldCount: 2,
    });
    // Neither a wrong number nor another reconnect gives them up.
    expect((await startEmpty(1)).body.error.code).toBe(
      "CLOUDFLARE_LOST_WORLDS_CHANGED",
    );
    expect((await s.connect()).body.error).toMatchObject(lost);
    expect(listed()).toHaveLength(3);

    expect((await startEmpty(2)).body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
      worldCount: 0,
    });
    expect(listed()).toEqual([{ world_id: "w_ours" }]);
    expect(actions()).toContain("cloudflare.start_empty");
  });

  it("starts empty after a disconnect too", async () => {
    await s.connect();
    addWorlds();
    await disconnect();
    s.cloudflare.databases = [];
    await s.connect();
    expect((await s.status()).state).toBe("DATABASE_LOST");
    expect((await startEmpty(2)).body.connection).toMatchObject({
      state: "CONNECTED",
      disconnectTime: null,
    });
  });

  it("checks again without a sign-in, once the user repaired the database", async () => {
    const recheck = () => h.call("POST", `${CLOUDFLARE}/recheck`);
    const needed = { error: { code: "CLOUDFLARE_SIGN_IN_NEEDED" } };
    expect((await recheck()).body).toMatchObject(needed);
    s.worlds.objects = ["trigger_x"];
    expect((await s.connect()).body.connection.state).toBe("DATABASE_CHANGED");
    expect((await recheck()).body.connection.state).toBe("DATABASE_CHANGED");
    s.worlds.objects = [];
    const changes = [...s.cloudflare.changes];
    expect((await recheck()).body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
    expect(s.cloudflare.changes).toEqual(changes);
    await disconnect();
    expect((await recheck()).body).toMatchObject(needed);
  });

  it("shows a connection that worlds-api no longer has as disconnected", async () => {
    await s.connect();
    s.worlds.erase();
    expect((await s.status()).state).toBe("DISCONNECTED");
    expect((await disconnect()).status).toBe(200);
  });

  it("does nothing while a setup runs, and keeps the state when worlds-api is down", async () => {
    await s.connect();
    s.worlds.down = true;
    expect((await disconnect()).body.error.code).toBe("WORLDS_UNAVAILABLE");
    s.worlds.down = false;
    expect((await s.status()).state).toBe("CONNECTED");
    h.run("UPDATE cloudflare_connections SET setup_expire_time = '2999-01-01'");
    for (const res of [await disconnect(), await startEmpty(0)]) {
      expect(res).toMatchObject({
        status: 409,
        body: { error: { code: "CLOUDFLARE_SETUP_RUNNING" } },
      });
    }
  });

  describe("account export and deletion", () => {
    const EXPORT = "/v1/users/me/export";
    const DELETION = "/v1/users/me/deletion";
    const counted = () => {
      const handle = s.worlds.handle.bind(s.worlds);
      const seen: string[] = [];
      s.worlds.handle = async (req, url) => {
        if (url.pathname.includes("/connections")) return handle(req, url);
        seen.push(`${req.method} ${url.pathname}`);
        return url.pathname.endsWith("/delete")
          ? reply({ deletedWorlds: 0, revokedKeys: 0 })
          : reply(usageReply([]));
      };
      return seen;
    };

    it("exports the connection without a key", async () => {
      counted();
      const before = await h.call("GET", EXPORT);
      expect(before.body.cloudflareConnection).toBeNull();
      await s.connect();
      const res = await h.call("GET", EXPORT);
      expect(res.body.cloudflareConnection).toMatchObject({
        state: "CONNECTED",
        accountId: ACCOUNT_A.id,
      });
      const key = s.worlds.connections[0]!.keys[0]!;
      expect(JSON.stringify(res.body)).not.toContain(key);
    });

    it("says what is left in Cloudflare, then deletes our key and records", async () => {
      const seen = counted();
      await s.connect();
      const start = await h.call("POST", DELETION);
      expect(start.body.cloudflareConnection).toMatchObject({
        accountName: ACCOUNT_A.name,
        resources: { databaseName: s.cloudflare.databases[0]!.name },
      });
      const { confirmationToken } = start.body;
      const confirm = () =>
        h.call("DELETE", "/v1/users/me", { confirmationToken });

      h.run(
        "UPDATE cloudflare_connections SET setup_expire_time = '2999-01-01'",
      );
      expect((await confirm()).body.error.code).toBe(
        "CLOUDFLARE_SETUP_RUNNING",
      );
      h.run("UPDATE cloudflare_connections SET setup_expire_time = NULL");
      expect((await confirm()).status).toBe(204);
      // worlds-api erases the keys as part of this call.
      expect(seen).toContain(`POST /admin/namespaces/${h.user.uid}/delete`);
      expect(h.rows("SELECT * FROM cloudflare_connections")).toEqual([]);
    });

    it("can be repeated when the last step failed after the keys were erased", async () => {
      counted();
      await s.connect();
      const start = async () => (await h.call("POST", DELETION)).body;
      const confirm = async (confirmationToken: string) =>
        (await h.call("DELETE", "/v1/users/me", { confirmationToken })).status;
      h.run(
        "CREATE TRIGGER stop BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'stop'); END",
      );
      expect(await confirm((await start()).confirmationToken)).toBe(500);
      s.worlds.erase();
      h.run("DROP TRIGGER stop; DELETE FROM deletion_requests");

      expect((await h.call("GET", EXPORT)).status).toBe(200);
      const again = await start();
      expect(again.cloudflareConnection).toMatchObject({
        state: "DISCONNECTED",
        resources: { databaseName: s.cloudflare.databases[0]!.name },
      });
      expect(await confirm(again.confirmationToken)).toBe(204);
    });

    it("waits for a late change before it deletes the account", async () => {
      counted();
      ACCESS.maxMs = 100;
      s.worlds.slowPrepare = { release: () => {} };
      await s.connect();
      const { confirmationToken } = (await h.call("POST", DELETION)).body;
      const confirm = () =>
        h.call("DELETE", "/v1/users/me", { confirmationToken });
      expect((await confirm()).body.error.code).toBe(
        "CLOUDFLARE_SETUP_RUNNING",
      );
      expect((await disconnect()).body.error.code).toBe(
        "CLOUDFLARE_SETUP_RUNNING",
      );
      s.worlds.slowPrepare.release();
      h.run(
        "UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01'",
      );
      expect((await confirm()).status).toBe(204);
    });

    it("starts no setup for an account that is being deleted", async () => {
      const page = await h.start();
      h.run("UPDATE users SET state = 'deleting'");
      const back = h.signIn.approve(page);
      expect((await h.call("POST", `${CLOUDFLARE}/finish`, back)).status).toBe(
        409,
      );
      expect(h.signIn.live.size).toBe(0);
      expect(s.worlds.connections).toEqual([]);
    });

    it("works before the migration has run", async () => {
      counted();
      h.run(
        "DROP TABLE cloudflare_connections; DROP TABLE cloudflare_resources",
      );
      expect((await h.call("GET", EXPORT)).status).toBe(200);
      const { confirmationToken } = (await h.call("POST", DELETION)).body;
      const done = await h.call("DELETE", "/v1/users/me", {
        confirmationToken,
      });
      expect(done.status).toBe(204);
    });
  });
});
