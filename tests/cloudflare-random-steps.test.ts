import { describe, expect, it } from "vitest";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

/** Set RANDOM_RUNS to try more orders than CI does. */
const FIRST = Number(process.env.RANDOM_FIRST ?? 0);
const RUNS = Number(process.env.RANDOM_RUNS ?? 40);
const STEPS = 25;

/** Where a sign-in can fail, before or after Cloudflare did what we asked. */
const FAILURES = [
  /GET .*\/workers\/subdomain$/,
  /GET .*\/d1\/database$/,
  /POST .*\/d1\/database$/,
  /POST .*\/query$/,
  /GET .*\/vectorize\/v2\/indexes\/[^/]+$/,
  /PUT .*\/scripts\//,
  /POST .*\/scripts\/.*\/subdomain$/,
];

/** The same numbers for the same seed (mulberry32). */
function random(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

describe("any order of what a user does and what fails", () => {
  const s = useSetupHarness();
  const { h } = s;
  /** What happened in any of the orders, so that they can't all test nothing. */
  const seen = new Set<string>();
  type Database = (typeof s.cloudflare.databases)[number];

  it.each(Array.from({ length: RUNS }, (_, i) => FIRST + i))(
    "seed %i",
    async (seed) => {
      const next = random(seed);
      /** The one that has the worlds. */
      let home: Database | undefined;
      const deleted: Database[] = [];
      const emptied = new Map<Database, string>();
      const log: string[] = [];
      const connection = () => s.worlds.connections[0]!;
      const some = <T>(list: T[]) => list[next(list.length)];
      /** Often the one with the worlds, because that is what matters. */
      const someDatabase = (list: Database[]) =>
        home && list.includes(home) && next(2) === 0 ? home : some(list);
      const post = async (path: string, body?: object) =>
        (await h.call("POST", `${CLOUDFLARE}/${path}`, body)).body;
      const bound = () => {
        const { workerName } = connection().keys.at(-1) ?? { workerName: "" };
        const worker = s.cloudflare.scripts.get(workerName);
        return worker?.metadata.bindings.find((b) => b.name === "DB")?.id;
      };
      // Something came back. Within the 15 minutes after a look, that can go wrong,
      // which is known. So here, the look is always older.
      const age = () =>
        h.run(
          "UPDATE cloudflare_resources SET database_look_time = '2026-01-01T00:00:00.000Z' WHERE database_look_time IS NOT NULL",
        );
      const signIn = async () => {
        h.run("DELETE FROM rate_limit_entries");
        return (await s.connect()).body;
      };
      /** Empties one in place, as Time Travel to before the first write does. */
      const empty = (one: Database) => {
        if (one.storageId) emptied.set(one, one.storageId);
        one.storageId = undefined;
      };
      const fill = (one: Database) => {
        one.storageId = emptied.get(one);
        emptied.delete(one);
      };
      const restore = (one: Database) => {
        deleted.splice(deleted.indexOf(one), 1);
        s.cloudflare.databases.push(one);
      };

      const actions: Record<string, () => unknown> = {
        signIn,
        failedSignIn: async () => {
          s.cloudflare.failure = {
            on: some(FAILURES)!,
            answer: null,
            after: next(2) === 0,
          };
          await signIn();
          s.cloudflare.failure = null;
        },
        delete: () => {
          const one = someDatabase(s.cloudflare.databases);
          if (!one) return;
          s.cloudflare.databases = s.cloudflare.databases.filter(
            (d) => d !== one,
          );
          deleted.push(one);
        },
        restore: () => {
          const one = someDatabase(deleted);
          if (!one) return;
          if (next(2) === 0) one.name = `renamed-${log.length}`;
          restore(one);
          age();
        },
        empty: () => {
          const one = someDatabase(s.cloudflare.databases);
          if (one) empty(one);
        },
        fill: () => {
          const one = some([...emptied.keys()]);
          // Our own ID may have been written into it since.
          if (one && !one.storageId) fill(one);
          age();
        },
        copy: () => {
          const one = someDatabase(s.cloudflare.databases);
          if (!one) return;
          const uuid = crypto.randomUUID();
          const name = `${one.name}-copy`;
          s.cloudflare.databases.push({ ...one, uuid, name });
          age();
        },
        recheck: () => post("recheck"),
        startEmpty: () =>
          post("start-empty", { lostWorlds: connection().worlds.length }),
        startEmptyWithoutAnswer: async () => {
          s.worlds.loseAnswer = true;
          await actions.startEmpty!();
          s.worlds.loseAnswer = false;
        },
        disconnect: () => h.call("DELETE", CLOUDFLARE),
        newWorld: async () => {
          if ((await s.status()).state !== "CONNECTED") return;
          connection().worlds.push(`w_${log.length}`);
        },
      };

      const findHome = () => {
        const one = s.cloudflare.databases.find((d) => d.uuid === bound());
        return one?.storageId === connection().storageId ? one : undefined;
      };
      expect((await signIn()).connection?.state).toBe("CONNECTED");
      home = findHome();
      for (let step = 0; step < STEPS; step++) {
        // Most of it needs a sign-in to be seen.
        const name = next(4) === 0 ? "signIn" : some(Object.keys(actions))!;
        log.push(name);
        const why = `seed ${seed}: ${log.join(", ")}`;
        const { storageId } = connection();
        const wasThere = s.cloudflare.databases.some(
          (one) => one === home && one.storageId === storageId,
        );
        const hadWorlds = connection().worlds.length > 0;
        await actions[name]!();
        // No setup is running: its answer got lost, and its time is over.
        h.run(
          "UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01T00:00:00.000Z' WHERE setup_expire_time IS NOT NULL",
        );

        const newHome = findHome();
        if (newHome && connection().storageId === storageId && hadWorlds) {
          expect(newHome.uuid, `${why}: left its worlds behind`).toBe(
            home!.uuid,
          );
        }
        home = newHome ?? home;
        if (connection().storageId !== storageId) {
          seen.add("gave up");
          expect(wasThere, `${why}: gave up a database that is there`).toBe(
            false,
          );
        }
        const { state, resources, problem } = await s.status();
        seen.add(state);
        for (const { id } of problem?.databaseCopies ?? []) {
          seen.add("copies");
          expect(id, `${why}: calls it a copy`).not.toBe(home!.uuid);
        }
        if (resources?.unusedDatabaseNames.length) seen.add("unused");
        if (state === "CONNECTED") {
          expect(resources!.databaseId, `${why}: names another one`).toBe(
            bound(),
          );
        }
        for (const unused of resources?.unusedDatabaseNames ?? []) {
          const one = s.cloudflare.databases.find((d) => d.name === unused);
          if (!one) continue;
          expect(one.uuid, `${why}: calls it unused`).not.toBe(bound());
          expect(one.storageId, `${why}: calls it unused`).toBeUndefined();
        }
      }

      // Whatever happened, restoring the database that has the worlds helps.
      const { storageId, worlds } = connection();
      const one = home!;
      if ((one.storageId ?? emptied.get(one)) !== storageId) return;
      if (deleted.includes(one)) {
        restore(one);
        seen.add("restored");
      }
      if (!one.storageId) fill(one);
      const { connection: after, error } = await signIn();
      const why = `seed ${seed}: ${log.join(", ")}, restored: ${error?.code}`;
      expect(after?.state, why).toBe("CONNECTED");
      expect(bound(), why).toBe(one.uuid);
      expect(after.worldCount, why).toBe(worlds.length);
    },
    // About a second each, but over five on a busy build machine.
    30_000,
  );

  it("came across everything that matters", () => {
    expect([...seen]).toEqual(
      expect.arrayContaining([
        "CONNECTED",
        "copies",
        "DATABASE_LOST",
        "DISCONNECTED",
        "gave up",
        "restored",
        "unused",
      ]),
    );
  });
});
