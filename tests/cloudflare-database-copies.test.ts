import { beforeEach, describe, expect, it } from "vitest";
import { reply } from "./helpers/cloudflare-fake";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";
import { usageReply } from "./helpers/usage-harness";

/** What we keep about copies of our database that a sign-in found. */
describe("the names and IDs of database copies", () => {
  const s = useSetupHarness();
  const { h } = s;

  const COPY = { id: "copy", name: "a-copy" };
  const stored = () =>
    h
      .rows<{ database_copies: string }>(
        "SELECT database_copies FROM cloudflare_connections",
      )
      .map((row) => JSON.parse(row.database_copies) as unknown);
  const exported = async () => {
    const { status, body } = await h.call("GET", "/v1/users/me/export");
    expect(status).toBe(200);
    return (body as unknown as { cloudflareDatabaseCopies: unknown })
      .cloudflareDatabaseCopies;
  };

  // The export also asks worlds-api for the usage.
  beforeEach(() => {
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = async (req, url) =>
      url.pathname.includes("/connections")
        ? handle(req, url)
        : reply(usageReply([]));
  });

  /** The user deletes our database and keeps a copy, which a sign-in then finds. */
  const findCopy = async () => {
    await s.connect();
    s.worlds.connections[0]!.worlds.push("w_kept");
    const original = s.cloudflare.databases[0]!;
    const copy = { ...original, uuid: COPY.id, name: `${original.name}-copy` };
    s.cloudflare.databases = [copy];
    const { error } = (await s.connect()).body;
    expect(error.code).toBe("CLOUDFLARE_DATABASE_UNCLEAR");
    const copies = [{ id: copy.uuid, name: copy.name }];
    expect(stored()).toEqual([copies]);
    return { original, copy, copies };
  };

  it("are deleted when a sign-in succeeds", async () => {
    const { original, copy } = await findCopy();
    s.cloudflare.databases = [original, copy];
    expect((await s.connect()).body.connection.state).toBe("CONNECTED");
    expect(stored()).toEqual([[]]);
  });

  it("are deleted when the user disconnects", async () => {
    await findCopy();
    const { body } = await h.call("DELETE", CLOUDFLARE);
    expect(body.connection.state).toBe("DISCONNECTED");
    expect(stored()).toEqual([[]]);
  });

  it("are deleted when a check finds the database again", async () => {
    const { original, copy } = await findCopy();
    s.cloudflare.databases = [original, copy];
    const { body } = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(body.connection.state).toBe("CONNECTED");
    expect(stored()).toEqual([[]]);
  });

  it("are kept while a disconnect fails", async () => {
    const { copies } = await findCopy();
    s.worlds.handle = async () => Response.json({}, { status: 500 });
    expect((await h.call("DELETE", CLOUDFLARE)).status).not.toBe(200);
    expect(stored()).toEqual([copies]);
  });

  // Before this, a sign-in that worked left the list of an earlier one in place.
  it.each([
    ["signs in", () => s.connect()],
    ["checks again", () => h.call("POST", `${CLOUDFLARE}/recheck`)],
    ["disconnects", () => h.call("DELETE", CLOUDFLARE)],
  ])(
    "that an old version left are deleted when the user %s",
    async (_, act) => {
      await s.connect();
      h.run(
        `UPDATE cloudflare_connections SET database_copies = '${JSON.stringify([COPY])}'`,
      );
      expect((await act()).status).toBe(200);
      expect(stored()).toEqual([[]]);
    },
  );

  it("are in the export whenever they are stored", async () => {
    const { copies } = await findCopy();
    expect(await exported()).toEqual(copies);
    // The connection no longer names them, because the problem is solved.
    h.run("UPDATE cloudflare_connections SET problem = NULL");
    expect((await s.status()).problem?.databaseCopies).toBeUndefined();
    expect(await exported()).toEqual(copies);
  });

  it("are an empty list in the export of a user who never connected", async () => {
    expect(await exported()).toEqual([]);
  });
});
