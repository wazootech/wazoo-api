import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { recordDeletion } from "../src/lib/deleted-worlds";
import { NAMES_KEPT_BEFORE } from "../src/lib/privacy-cleanup";
import { ACCOUNT_A, ACCOUNT_B, reply } from "./helpers/cloudflare-fake";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";
import { usageReply } from "./helpers/usage-harness";

const HOUR_MS = 60 * 60 * 1000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

describe("what a user is told and what is erased", () => {
  const s = useSetupHarness();
  const { h } = s;
  const hourly = () => worker.scheduled({}, h.env);
  const count = (table: string) =>
    h.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n;
  const unconfirmed = async () => (await s.status()).accessUnconfirmedTime;
  /** Moves the noted sign-ins into the past. */
  const age = (ms: number) =>
    h.run(`UPDATE cloudflare_open_access SET start_time = '${at(-ms)}'`);

  it("says later that an access could not be confirmed as ended", async () => {
    h.signIn.revokeFailures = 3;
    await s.connect();
    // The answer to the setup says it. This is for someone who missed that.
    expect(await unconfirmed()).toBeNull();
    age(HOUR_MS);
    const since = await unconfirmed();
    expect(Date.parse(since!)).toBeLessThan(Date.now() - HOUR_MS + 1000);
    // Ending a newer access doesn't end that one.
    h.signIn.live.clear();
    await s.connect();
    expect(await unconfirmed()).toBe(since);
  });

  it("says it also when there is no connection yet", async () => {
    h.signIn.loseAnswer = "cut";
    expect((await s.connect()).status).toBe(502);
    age(HOUR_MS);
    expect(await s.status()).toMatchObject({
      state: "NOT_CONNECTED",
      accessUnconfirmedTime: expect.any(String),
    });
  });

  it("says it when the server stopped during the setup", async () => {
    const back = h.signIn.approve(await h.start());
    s.cloudflare.hangs = /POST .*\/d1\/database/;
    void h.call("POST", `${CLOUDFLARE}/finish`, back);
    while (count("cloudflare_open_access") === 0) {
      await new Promise((r) => setTimeout(r, 1));
    }
    age(HOUR_MS);
    expect(await unconfirmed()).not.toBeNull();
    s.cloudflare.resume();
    await Promise.all(h.waiting);
    expect(await unconfirmed()).toBeNull();
  });

  it("keeps the sign-in when the note can't be written", async () => {
    const back = h.signIn.approve(await h.start());
    const finish = () => h.call("POST", `${CLOUDFLARE}/finish`, back);
    h.run("ALTER TABLE cloudflare_open_access RENAME TO away");
    expect(await finish()).toMatchObject({
      status: 500,
      body: { error: { code: "INTERNAL" } },
    });
    expect(h.signIn.issued).toEqual([]);
    h.run("ALTER TABLE away RENAME TO cloudflare_open_access");
    expect((await finish()).status).toBe(200);
    // A sign-in that was used before leaves no note either.
    expect((await finish()).body.error.code).toBe("CLOUDFLARE_SIGN_IN_INVALID");
    expect(count("cloudflare_open_access")).toBe(0);
  });

  it("notes nothing when the access ended", async () => {
    await s.connect();
    await s.connect({ scopes: "d1.write" });
    expect(count("cloudflare_open_access")).toBe(0);
  });

  it("deletes expired sign-ins and old notes every hour", async () => {
    await h.start();
    await hourly();
    expect(count("cloudflare_sign_ins")).toBe(1);
    h.run(`UPDATE cloudflare_sign_ins SET expire_time = '${at(-1000)}'`);
    await hourly();
    expect(count("cloudflare_sign_ins")).toBe(0);

    h.signIn.revokeFailures = 3;
    await s.connect();
    age(29 * 24 * HOUR_MS);
    await hourly();
    expect(count("cloudflare_open_access")).toBe(1);
    age(31 * 24 * HOUR_MS);
    await hourly();
    expect(count("cloudflare_open_access")).toBe(0);
  });

  it("runs before the migrations", async () => {
    h.run("DROP TABLE cloudflare_sign_ins; DROP TABLE cloudflare_open_access");
    await hourly();
    expect((await s.status()).accessUnconfirmedTime).toBeNull();
  });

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

  it("exports where each world is, and our records of the accounts", async () => {
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = async (req, url) =>
      url.pathname.includes("/connections")
        ? handle(req, url)
        : reply(usageReply([]));
    const get = async () =>
      (await h.call("GET", "/v1/users/me/export")).body as unknown as {
        worlds: unknown[];
        cloudflareResources: unknown[];
      };
    expect((await get()).cloudflareResources).toEqual([]);
    await s.connect();
    await h.call("DELETE", CLOUDFLARE);
    await s.connect({ accounts: [ACCOUNT_B] });
    h.run(`INSERT INTO worlds (world_id, user_uid, display_name, storage_location)
      VALUES ('w_1', '${h.user.uid}', 'A', 'CLOUDFLARE'), ('w_2', '${h.user.uid}', 'B', NULL)`);
    const { worlds, cloudflareResources } = await get();
    expect(worlds).toEqual([
      expect.objectContaining({ id: "w_1", storageLocation: "CLOUDFLARE" }),
      expect.objectContaining({ id: "w_2", storageLocation: "WAZOO" }),
    ]);
    const known = h.rows<{ database_id: string; address: string }>(
      "SELECT database_id, address FROM cloudflare_resources ORDER BY account_id",
    );
    expect(cloudflareResources).toEqual(
      [ACCOUNT_A, ACCOUNT_B].map(({ id }, i) => ({
        accountId: id,
        databaseId: known[i]!.database_id,
        workerAddress: known[i]!.address,
      })),
    );
    expect(known[0]!.address).toMatch(/^https:/);
  });
});
