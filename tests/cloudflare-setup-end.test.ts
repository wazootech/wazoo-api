import { afterEach, describe, expect, it } from "vitest";
import { ACCESS } from "../src/lib/cloudflare/access";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

describe("how a Cloudflare setup ends", () => {
  const s = useSetupHarness();
  const { h } = s;

  // However a setup ends, no access is left, and no trace of it.
  afterEach(() => {
    expect(h.signIn.live.size).toBe(0);
    const traces = h.traces();
    for (const token of h.signIn.issued) expect(traces).not.toContain(token);
  });

  it("waits for a new Worker to answer, with the access already ended", async () => {
    s.worlds.unreachable = 3;
    const activate = s.worlds.handle.bind(s.worlds);
    const liveDuringActivation: number[] = [];
    s.worlds.handle = (req, url) => {
      if (url.pathname.endsWith("/activate")) {
        liveDuringActivation.push(h.signIn.live.size);
      }
      return activate(req, url);
    };
    expect((await s.connect()).status).toBe(200);
    expect(liveDuringActivation).toEqual([0, 0, 0, 0]);

    s.worlds.unreachable = 1000;
    s.worlds.latestVersion = "0.2.0";
    expect(await s.connect()).toMatchObject({
      status: 502,
      body: { error: { code: "CLOUDFLARE_WORKER_UNREACHABLE" } },
    });
    // The earlier version keeps working.
    expect(await s.status()).toMatchObject({
      state: "CONNECTED",
      problem: { code: "CLOUDFLARE_WORKER_UNREACHABLE" },
      updateAvailable: true,
    });
  });

  it("runs one setup at a time, and lets a new one continue a cut-off one", async () => {
    await s.connect();
    h.run("UPDATE cloudflare_connections SET setup_expire_time = '2999-01-01'");
    expect((await s.status()).state).toBe("SETTING_UP");
    expect(await s.connect()).toMatchObject({
      status: 409,
      body: { error: { code: "CLOUDFLARE_SETUP_RUNNING" } },
    });
    h.run(
      "UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01', connect_time = NULL",
    );
    expect(await s.status()).toMatchObject({
      state: "SETUP_FAILED",
      problem: { code: "CLOUDFLARE_SETUP_INTERRUPTED" },
    });
    expect((await s.connect()).body.connection.state).toBe("CONNECTED");
    expect(s.cloudflare.databases).toHaveLength(1);
  });

  it("shows a problem that a newer version saved, and lets a recheck end it", async () => {
    await s.connect();
    h.run("UPDATE cloudflare_connections SET problem = 'CLOUDFLARE_NEWER'");
    expect(await h.call("GET", CLOUDFLARE)).toMatchObject({
      status: 200,
      body: {
        connection: {
          state: "CONNECTED",
          problem: {
            code: "CLOUDFLARE_NEWER",
            message: expect.stringContaining("could not check"),
          },
        },
      },
    });
    const { body } = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
    });
  });

  it("goes on after the user closes the tab", async () => {
    s.worlds.unreachable = 2;
    const back = h.signIn.approve(await h.start());
    h.waiting = [];
    // Nobody waits for this answer, as when the request is dropped.
    void h.call("POST", `${CLOUDFLARE}/finish`, back);
    while (h.waiting.length === 0) await new Promise((r) => setTimeout(r, 1));
    await Promise.all(h.waiting);
    expect((await s.status()).state).toBe("CONNECTED");
  });

  it("ends the access in time when Cloudflare doesn't answer", async () => {
    ACCESS.maxMs = 100;
    s.cloudflare.hangs = /POST .*\/d1\/database/;
    expect(await s.connect()).toMatchObject({
      status: 502,
      body: { error: { code: "CLOUDFLARE_SETUP_FAILED" } },
    });
    expect(h.signIn.live.size).toBe(0);
    expect((await s.status()).state).toBe("SETUP_FAILED");
    // The late answer comes, and nothing goes on from there.
    const before = [...s.cloudflare.changes];
    s.cloudflare.hangs = null;
    s.cloudflare.resume();
    await new Promise((r) => setTimeout(r, 50));
    expect(s.cloudflare.changes).toEqual(before);
    expect(s.cloudflare.scripts.size).toBe(0);
    ACCESS.maxMs = 18_000;
    expect((await s.connect()).body.connection.state).toBe("CONNECTED");
    expect(s.cloudflare.databases).toHaveLength(1);
  });

  it("lets nothing else run while a late change could still be made", async () => {
    ACCESS.maxMs = 100;
    s.worlds.slowPrepare = { release: () => {} };
    expect((await s.connect()).body.error.code).toBe("CLOUDFLARE_SETUP_FAILED");
    expect((await s.status()).state).toBe("SETTING_UP");
    ACCESS.maxMs = 18_000;
    expect((await s.connect()).body.error.code).toBe(
      "CLOUDFLARE_SETUP_RUNNING",
    );
    s.worlds.slowPrepare.release();
    s.worlds.slowPrepare = null;
    await new Promise((r) => setTimeout(r, 50));
    // The late one was recorded, and changed nothing in the user's account.
    expect(s.worlds.connections).toHaveLength(1);
    expect(s.cloudflare.changes).toEqual([]);
    h.run("UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01'");
    expect((await s.connect()).body.connection.state).toBe("CONNECTED");
  });

  it("says when its access may still be open", async () => {
    h.signIn.revokeFailures = 3;
    const res = await s.connect();
    expect(res.body).toMatchObject({
      connection: { state: "CONNECTED" },
      accessNotice: expect.stringContaining("access-management/authorization"),
    });
    h.signIn.live.clear();
    expect((await s.connect()).body).toMatchObject({ accessNotice: null });
    h.signIn.loseAnswer = "cut";
    expect((await s.connect()).body.error).toMatchObject({
      code: "CLOUDFLARE_SIGN_IN_FAILED",
      accessNotice: expect.stringContaining("access-management/authorization"),
    });
    h.signIn.live.clear();
  });

  it("asks for a new sign-in when the key was replaced meanwhile", async () => {
    await s.connect();
    s.worlds.handle = async () =>
      Response.json({ error: { code: "INVALID_ADDRESS" } }, { status: 400 });
    const { body } = await h.call("POST", `${CLOUDFLARE}/recheck`);
    expect(body.error.code).toBe("CLOUDFLARE_SIGN_IN_NEEDED");
  });
});
