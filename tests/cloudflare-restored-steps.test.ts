import { describe, expect, it, vi } from "vitest";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

// A slow build machine needs more than the default of 5 seconds.
vi.setConfig({ testTimeout: 30_000 });

/** Every request to Cloudflare from the look for the database on, and worlds-api's answer. */
const STEPS: [string, RegExp][] = [
  ["the address", /GET .*\/workers\/subdomain$/],
  ["the list of databases", /GET .*\/d1\/database$/],
  ["the question for the ID", /POST .*\/query$/],
  ["the index", /GET .*\/vectorize\/v2\/indexes\/[^/]+$/],
  ["the upload", /PUT .*\/scripts\//],
  ["turning the address on", /POST .*\/scripts\/.*\/subdomain$/],
  ["the activation", /activate/],
];

describe.each(STEPS)(
  "a sign-in that finds the restored database and stops at %s",
  (_name, on) => {
    const s = useSetupHarness();
    const { h } = s;
    const bound = () =>
      [...s.cloudflare.scripts.values()]
        .at(-1)!
        .metadata.bindings.find((b) => b.name === "DB")!.id;

    /** Loses the database, restores it next to the new one, and lets a sign-in fail. */
    const stop = async () => {
      await s.connect();
      const connection = s.worlds.connections[0]!;
      connection.worlds.push("w_kept");
      const old = {
        ...s.cloudflare.databases[0]!,
        storageId: connection.storageId!,
      };
      s.cloudflare.databases = [];
      expect((await s.connect()).status).toBe(409);
      const fresh = s.cloudflare.databases[0]!;
      s.cloudflare.databases = [fresh, old];
      const handle = s.worlds.handle.bind(s.worlds);
      if (on.test("activate")) {
        s.worlds.handle = async (req, url) =>
          url.pathname.endsWith("/activate")
            ? Response.json(
                { error: { code: "DATABASE_LOST" } },
                { status: 409 },
              )
            : handle(req, url);
      } else s.cloudflare.failure = { on, answer: null };
      expect((await s.connect()).status).toBe(502);
      expect(s.cloudflare.failure).toBeNull();
      s.worlds.handle = handle;
      return { old, fresh };
    };
    /** Whatever happened, nothing is given up, and nothing is wrongly called unused. */
    const nothingLost = async (old: string) => {
      expect(s.worlds.connections[0]!.worlds).toEqual(["w_kept"]);
      expect(s.cloudflare.databases).toHaveLength(2);
      const { state, resources } = await s.status();
      expect(resources!.databaseId).toBe(old);
      if (bound() !== old) {
        expect(state).not.toBe("CONNECTED");
        expect(resources!.unusedDatabaseNames).toEqual([]);
      }
    };
    /** The next sign-in puts everything right. */
    const finishes = async (old: string, fresh: string) => {
      const { connection } = (await s.connect()).body;
      expect(connection).toMatchObject({
        state: "CONNECTED",
        worldCount: 1,
        resources: { databaseId: old, unusedDatabaseNames: [fresh] },
      });
      expect(bound()).toBe(old);
    };

    it.each([
      ["sign in again", null],
      ["check again", () => h.call("POST", `${CLOUDFLARE}/recheck`)],
      [
        "start empty",
        async () => {
          const body = { lostWorlds: 1 };
          const res = await h.call("POST", `${CLOUDFLARE}/start-empty`, body);
          expect(res.body.error.code).toBe("CLOUDFLARE_LOOK_NEEDED");
        },
      ],
      [
        "start empty after a request that was cut off",
        async () => {
          const start = () =>
            h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds: 1 });
          const cutOff = (expireTime: string) =>
            h.run(
              `UPDATE cloudflare_connections SET problem = NULL, setup_id = 'cut', setup_expire_time = '${expireTime}'`,
            );
          cutOff("2999-01-01T00:00:00.000Z");
          expect((await start()).body.error.code).toBe(
            "CLOUDFLARE_SETUP_RUNNING",
          );
          cutOff("2026-01-01T00:00:00.000Z");
          expect((await start()).body.error.code).toBe(
            "CLOUDFLARE_LOOK_NEEDED",
          );
        },
      ],
      ["disconnect", () => h.call("DELETE", CLOUDFLARE)],
    ] as [string, null | (() => Promise<unknown>)][])(
      "keeps everything, then: %s",
      async (_action, act) => {
        const { old, fresh } = await stop();
        await nothingLost(old.uuid);
        if (act) {
          await act();
          await nothingLost(old.uuid);
        }
        await finishes(old.uuid, fresh.name);
      },
    );
  },
);
