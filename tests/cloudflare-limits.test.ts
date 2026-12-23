import { describe, expect, it } from "vitest";
import { ERRORS } from "../src/lib/cloudflare/messages";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

/** What worlds-api calls the limits of a Cloudflare plan, and what we call them. */
const LIMITS = [
  ["DAILY_LIMIT", "CLOUDFLARE_DAILY_LIMIT"],
  ["ROWS_READ_LIMIT", "CLOUDFLARE_ROWS_READ_LIMIT"],
  ["ROWS_WRITTEN_LIMIT", "CLOUDFLARE_ROWS_WRITTEN_LIMIT"],
  ["DATABASE_FULL", "CLOUDFLARE_DATABASE_FULL"],
  ["STORAGE_FULL", "CLOUDFLARE_STORAGE_FULL"],
] as const;

describe.each(LIMITS)("the limit %s of a Cloudflare plan", (limit, code) => {
  const s = useSetupHarness();
  const { h } = s;
  const refused = { status: 502, body: { error: { code } } };
  /** Fails every activation and "start empty" with the limit. Returns how to end it. */
  function reachLimit() {
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = async (req, url) =>
      /\/(activate|start-empty)$/.test(url.pathname)
        ? Response.json({ error: { code: limit } }, { status: 502 })
        : handle(req, url);
    return () => (s.worlds.handle = handle);
  }

  it("shows in the status, and never advises a sign-in", async () => {
    await s.connect();
    s.worlds.checkCode = limit;
    const [, message] = ERRORS[code];
    expect(await s.status()).toMatchObject({
      state: "UNREACHABLE",
      problem: { code, message },
    });
    expect(message).not.toMatch(/sign.?in/i);
  });

  it("stops a first setup, which goes on without a sign-in", async () => {
    const end = reachLimit();
    expect(await s.connect()).toMatchObject(refused);
    expect(await s.status()).toMatchObject({
      state: "SETUP_FAILED",
      problem: { code },
    });
    end();
    const { body } = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
  });

  it("stops a recheck and starting empty", async () => {
    await s.connect();
    s.cloudflare.databases = [];
    await s.connect();
    const end = reachLimit();
    const recheck = () => h.call("POST", `${CLOUDFLARE}/recheck`);
    const start = () =>
      h.call("POST", `${CLOUDFLARE}/start-empty`, { lostWorlds: 0 });
    expect(await recheck()).toMatchObject(refused);
    expect(await start()).toMatchObject(refused);
    expect((await s.status()).state).toBe("DATABASE_LOST");
    end();
    expect((await start()).body.connection.state).toBe("CONNECTED");
  });
});
