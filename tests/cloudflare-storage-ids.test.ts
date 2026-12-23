import { expect, it, vi } from "vitest";
import { finishGivenUp } from "../src/lib/cloudflare/given-up";
import { fillStorageIds } from "../src/lib/cloudflare/storage-ids";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

const s = useSetupHarness();
const { h } = s;

const addWorld = (id: string, place: string, storageId?: string) =>
  h.run(
    `INSERT INTO worlds (world_id, user_uid, display_name, storage_location, storage_id) VALUES ('${id}', '${h.user.uid}', 'W', '${place}', ${storageId ? `'${storageId}'` : "NULL"})`,
  );
const ids = () =>
  Object.fromEntries(
    h
      .rows<{ world_id: string; storage_id: string | null }>(
        "SELECT world_id, storage_id FROM worlds",
      )
      .map((row) => [row.world_id, row.storage_id]),
  );

/** worlds-api knows only these. It returns the worlds that it was asked for. */
const answerWorlds = (known: Record<string, string>) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input, init).url);
    const id = pathname.split("/").at(-1)!;
    asked.push(id);
    return id in known
      ? Response.json({ id, storageId: known[id] })
      : Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  });
  return asked;
};

it("fills in only what is missing and what worlds-api knows", async () => {
  addWorld("w_a", "CLOUDFLARE");
  addWorld("w_gone", "CLOUDFLARE");
  addWorld("w_known", "CLOUDFLARE", "db_0");
  addWorld("w_wazoo", "WAZOO");
  const asked = answerWorlds({ w_a: "db_1", w_known: "db_2", w_wazoo: "db_3" });
  await fillStorageIds(h.env);
  expect(asked.sort()).toEqual(["w_a", "w_gone"]);
  expect(ids()).toEqual({
    w_a: "db_1",
    w_gone: null,
    w_known: "db_0",
    w_wazoo: null,
  });
});

it("removes nothing while worlds-api doesn't say what is in use", async () => {
  await s.connect();
  addWorld("w_a", "CLOUDFLARE", "db_1");
  Object.assign(s.worlds.connections[0]!, {
    storageId: undefined,
    removed: ["w_a"],
  });
  h.run(
    "UPDATE cloudflare_connections SET problem = 'CLOUDFLARE_START_EMPTY_UNFINISHED'",
  );
  await finishGivenUp(h.env);
  expect(ids()).toEqual({ w_a: "db_1" });
});

it("never shows the ID of a connection to the user", async () => {
  await s.connect();
  s.worlds.connections[0]!.storageId = "db_secret";
  s.cloudflare.databases[0]!.storageId = "db_secret";
  const status = await s.status();
  expect(status.state).toBe("CONNECTED");
  expect(JSON.stringify([status, h.logged])).not.toContain("db_secret");
});
