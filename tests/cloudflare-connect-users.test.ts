import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/lib/crypto";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

describe("connecting Cloudflare for listed users only", () => {
  const s = useSetupHarness();
  const { h } = s;
  const someone = "0".repeat(64);
  const user = () => h.user.uid;
  /** Every answer about Cloudflare that a user who never connected can get. */
  const answers = async () => [
    await h.call("GET", CLOUDFLARE),
    await h.call("POST", `${CLOUDFLARE}/sign-in`, {}),
    await h.call("POST", `${CLOUDFLARE}/finish`, { state: "s", code: "c" }),
    await h.call("POST", `${CLOUDFLARE}/recheck`),
    await h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds: 1 }),
    await h.call("DELETE", CLOUDFLARE),
    (await h.call("GET", "/v1/users/me/export")).body.cloudflareConnection,
  ];

  it("changes no answer for everyone else", async () => {
    h.env.CLOUDFLARE_CONNECT_ENABLED = undefined;
    const today = await answers();
    expect(today[0]).toMatchObject({
      status: 503,
      body: { error: { code: "CLOUDFLARE_NOT_AVAILABLE" } },
    });
    // Only a hash counts. A plain user ID must not work, or someone would list one.
    for (const users of ["", ",", someone, user(), "true", "*"]) {
      h.env.CLOUDFLARE_CONNECT_USERS = users;
      expect(await answers()).toEqual(today);
    }
    expect(h.rows("SELECT * FROM cloudflare_sign_ins")).toEqual([]);
  });

  it("lets a listed user connect, and disconnect after leaving the list", async () => {
    h.env.CLOUDFLARE_CONNECT_ENABLED = "false";
    h.env.CLOUDFLARE_CONNECT_USERS = `${someone}, ${await sha256Hex(user())}`;
    expect(await s.status()).toMatchObject({ state: "NOT_CONNECTED" });
    expect((await s.connect()).status).toBe(200);

    h.env.CLOUDFLARE_CONNECT_USERS = someone;
    expect(await s.status()).toMatchObject({ state: "CONNECTED" });
    const signIn = await h.call("POST", `${CLOUDFLARE}/sign-in`, {});
    expect(signIn.body.error.code).toBe("CLOUDFLARE_NOT_AVAILABLE");
    const { body } = await h.call("DELETE", CLOUDFLARE);
    expect(body.connection.state).toBe("DISCONNECTED");
  });

  it("is on for everyone without a list", async () => {
    h.env.CLOUDFLARE_CONNECT_USERS = someone;
    expect((await s.connect()).status).toBe(200);
  });

  it("keeps connections when it is turned off again, but starts and finishes none", async () => {
    const off = {
      status: 503,
      body: { error: { code: "CLOUDFLARE_NOT_AVAILABLE" } },
    };
    const signIn = () => h.call("POST", `${CLOUDFLARE}/sign-in`, {});
    h.env.CLOUDFLARE_CONNECT_USERS = someone;
    expect((await s.connect()).status).toBe(200);
    const back = h.signIn.approve(await h.start());
    const { issued } = h.signIn;
    const before = issued.length;

    h.env.CLOUDFLARE_CONNECT_ENABLED = "false";
    expect(await signIn()).toMatchObject(off);
    expect(await h.call("POST", `${CLOUDFLARE}/finish`, back)).toMatchObject(
      off,
    );
    expect(issued).toHaveLength(before);
    expect(await s.status()).toMatchObject({ state: "CONNECTED" });
    const recheck = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(recheck.body.connection.state).toBe("CONNECTED");

    const { body } = await h.call("DELETE", CLOUDFLARE);
    expect(body.connection.state).toBe("DISCONNECTED");
    expect(await signIn()).toMatchObject(off);
    expect(await s.status()).toMatchObject({ state: "DISCONNECTED" });
  });

  it("does what wrangler.toml says for a user who isn't listed", async () => {
    const toml = readFileSync("wrangler.toml", "utf8");
    const read = (name: string) =>
      new RegExp(`^${name} = (.*)$`, "m").exec(toml)?.[1];
    // Without the quotes, it would be a boolean, and off.
    const value = read("CLOUDFLARE_CONNECT_ENABLED");
    expect(['"true"', '"false"']).toContain(value);
    h.env.CLOUDFLARE_CONNECT_ENABLED = value?.replaceAll('"', "");
    h.env.CLOUDFLARE_CONNECT_USERS = read(
      "CLOUDFLARE_CONNECT_USERS",
    )?.replaceAll('"', "");
    const { status } = await h.call("GET", CLOUDFLARE);
    expect(status).toBe(value === '"true"' ? 200 : 503);
  });
});
