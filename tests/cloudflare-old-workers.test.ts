import { describe, expect, it } from "vitest";
import { ACTIVATION } from "../src/lib/cloudflare/activate";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

describe("the Workers of replaced keys", () => {
  const s = useSetupHarness();
  const { h } = s;
  const DELETE = /DELETE .*\/scripts\//;
  const workers = () => [...s.cloudflare.scripts.keys()];
  const deletions = () =>
    s.cloudflare.changes.filter((change) => DELETE.test(change));
  const replaceKey = () => s.connect({}, { replaceKey: true });

  it("stay listed until a sign-in deletes them", async () => {
    await s.connect();
    const [old] = workers();
    s.cloudflare.failure = { on: DELETE, answer: null };
    const { connection } = (await replaceKey()).body;
    expect(connection).toMatchObject({ state: "CONNECTED", oldWorkers: [old] });
    expect(connection.resources!.workerNames).toHaveLength(2);
    // Neither looking nor checking again can know that it is gone.
    expect((await s.status()).oldWorkers).toEqual([old]);
    const checked = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(checked.body.connection.oldWorkers).toEqual([old]);

    const later = (await s.connect()).body.connection;
    expect(later.oldWorkers).toEqual([]);
    expect(later.resources!.workerNames).toEqual(workers());
    expect(workers()).toHaveLength(1);
  });

  it.each([false, true])(
    "are deleted when connecting again, however slowly the new one starts (one gone: %s)",
    async (gone) => {
      await s.connect();
      s.cloudflare.failure = { on: DELETE, answer: null };
      await replaceKey();
      const old = workers();
      expect(old).toHaveLength(2);
      if (gone) s.cloudflare.scripts.delete(old[0]!);
      await h.call("DELETE", CLOUDFLARE);
      expect((await s.status()).oldWorkers).toEqual(
        expect.arrayContaining(old),
      );

      // More tries than fit into the wait while we have access.
      const { keyWaitMs } = ACTIVATION;
      ACTIVATION.keyWaitMs = 0;
      s.worlds.unreachable = 2;
      const { connection } = (await s.connect()).body;
      ACTIVATION.keyWaitMs = keyWaitMs;
      expect(connection).toMatchObject({ state: "CONNECTED", oldWorkers: [] });
      expect(connection.resources!.workerNames).toEqual(workers());
      expect(workers()).toHaveLength(1);
      expect(old).not.toContain(workers()[0]);
    },
  );

  it("are kept while a replaced key is still in use", async () => {
    await s.connect();
    const [inUse] = workers();
    s.worlds.unreachable = 1_000;
    expect((await replaceKey()).status).toBe(502);
    expect(workers()).toContain(inUse);
    expect(deletions()).toEqual([]);
    s.worlds.unreachable = 0;
    expect((await s.connect()).body.connection.oldWorkers).toEqual([]);
    expect(workers()).not.toContain(inUse);
  });

  it("are confirmed when the user deleted them, or the answer was lost", async () => {
    await s.connect();
    s.cloudflare.failure = { on: DELETE, answer: null, after: true };
    const { connection } = (await replaceKey()).body;
    expect(connection.oldWorkers).toHaveLength(1);
    expect(workers()).toHaveLength(1);
    const asked = deletions().length;
    expect((await s.connect()).body.connection).toMatchObject({
      oldWorkers: [],
      resources: { workerNames: workers() },
    });
    expect(deletions()).toHaveLength(asked);
  });

  it("are confirmed again when telling worlds-api failed", async () => {
    await s.connect();
    const [old] = workers();
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = async (req, url) => {
      const body = req.method === "POST" ? await req.clone().text() : "";
      if (body.includes("deletedWorkers"))
        return new Response("{}", { status: 503 });
      return handle(req, url);
    };
    expect((await replaceKey()).status).toBe(502);
    expect((await s.status()).oldWorkers).toEqual([old]);
    s.worlds.handle = handle;
    expect((await s.connect()).body.connection.oldWorkers).toEqual([]);
  });

  it("are never deleted when they aren't ours any more", async () => {
    await s.connect();
    const [old] = workers();
    s.cloudflare.scripts.get(old!)!.metadata.tags = ["theirs"];
    expect((await replaceKey()).body.connection.oldWorkers).toEqual([old]);
    expect(workers()).toContain(old);
    expect(deletions()).toEqual([]);
  });

  it("are never deleted when worlds-api doesn't name them", async () => {
    await s.connect();
    const [old] = workers();
    s.worlds.named = [];
    const { connection } = (await replaceKey()).body;
    expect(workers()).toContain(old);
    expect(deletions()).toEqual([]);
    expect(connection.resources!.workerNames).toContain(old);
  });

  it("never include the Worker in use, whatever worlds-api names", async () => {
    await s.connect();
    s.worlds.named = workers();
    expect((await s.connect()).body.connection.state).toBe("CONNECTED");
    expect(workers()).toEqual(s.worlds.named);
    expect(deletions()).toEqual([]);
  });
});
