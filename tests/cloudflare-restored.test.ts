import { describe, expect, it } from "vitest";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

/** The user deletes our database, and restores it after a new sign-in made another. */
describe("a deleted database that the user restored in Cloudflare", () => {
  const s = useSetupHarness();
  const taken = { body: { error: { code: "CLOUDFLARE_NAME_TAKEN" } } };

  /** Leaves the connection as lost. Returns the deleted database. */
  const lose = async () => {
    await s.connect();
    const connection = s.worlds.connections[0]!;
    connection.worlds.push("w_kept");
    const deleted = {
      ...s.cloudflare.databases[0]!,
      storageId: connection.storageId!,
    };
    s.cloudflare.databases = [];
    expect((await s.connect()).body.error).toMatchObject({
      code: "CLOUDFLARE_DATABASE_LOST",
      message: expect.stringContaining("within 7 days"),
    });
    return deleted;
  };

  it("is used again after a new sign-in, with its worlds", async () => {
    const deleted = await lose();
    s.cloudflare.databases = [deleted];
    expect((await s.connect()).status).toBe(200);
    expect(await s.status()).toMatchObject({
      state: "CONNECTED",
      problem: null,
      worldCount: 1,
    });
    // It is ours from now on, without asking it again.
    s.cloudflare.databases = [{ ...deleted, storageId: undefined }];
    expect((await s.connect()).status).toBe(200);
  });

  it("is not used when it has no ID or another one", async () => {
    const deleted = await lose();
    for (const storageId of [undefined, "another"]) {
      s.cloudflare.databases = [{ ...deleted, storageId }];
      expect(await s.connect()).toMatchObject(taken);
    }
  });

  it("is not used after the user gave up its worlds", async () => {
    const deleted = await lose();
    const { h } = s;
    const lostWorlds = 1;
    await h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds });
    s.cloudflare.databases = [deleted];
    expect(await s.connect()).toMatchObject(taken);
  });
});
