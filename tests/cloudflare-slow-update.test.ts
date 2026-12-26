import { describe, expect, it } from "vitest";
import { ACTIVATION } from "../src/lib/cloudflare/activate";
import { CLOUDFLARE } from "./helpers/cloudflare-harness";
import { useSetupHarness } from "./helpers/cloudflare-setup-harness";

const UPDATING = "CLOUDFLARE_WORKER_UPDATING";
const NO_INDEX = { scopes: "d1.write workers-scripts.admin" };

describe("an update while the old Worker still answers", () => {
  const s = useSetupHarness();
  const { h } = s;
  const recheck = async () =>
    (await h.call("POST", `${CLOUDFLARE}/recheck`)).body.connection;
  /** Lets the new Worker answer at the third try, with enough time on a slow computer. */
  function answerLater() {
    s.worlds.oldAnswers = 2;
    ACTIVATION.waitMs = 60_000;
  }
  /** Counts the activations from now on. */
  function countActivations() {
    const handle = s.worlds.handle.bind(s.worlds);
    const count = { of: 0 };
    s.worlds.handle = (req, url) => {
      if (url.pathname.endsWith("/activate")) count.of++;
      return handle(req, url);
    };
    return count;
  }

  it("waits until the new version answers", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    answerLater();
    const count = countActivations();
    expect((await s.connect()).body.connection).toMatchObject({
      state: "CONNECTED",
      problem: null,
      updateAvailable: false,
    });
    expect(count.of).toBe(3);
  });

  it("waits until the search index that was allowed later is in use", async () => {
    const first = (await s.connect(NO_INDEX)).body.connection;
    expect(first).toMatchObject({ searchByMeaning: false, problem: null });
    answerLater();
    expect((await s.connect()).body.connection).toMatchObject({
      searchByMeaning: true,
      problem: null,
    });
  });

  it("waits until an index that was left out is no longer in use", async () => {
    await s.connect();
    answerLater();
    expect((await s.connect(NO_INDEX)).body.connection).toMatchObject({
      searchByMeaning: false,
      problem: null,
    });
  });

  it.each([
    ["version", {}, "0.2.0"],
    ["search setting", NO_INDEX, "0.1.0"],
  ])(
    "says so when the wait is over, and a recheck finishes it (%s)",
    async (_, grant, version) => {
      await s.connect(grant);
      s.worlds.latestVersion = version;
      s.worlds.oldAnswers = 1_000;
      const res = await s.connect();
      expect(res.status).toBe(200);
      const waiting = {
        state: "CONNECTED",
        problem: {
          code: UPDATING,
          message: expect.stringContaining("Your worlds work"),
        },
      };
      expect(res.body.connection).toMatchObject(waiting);
      expect(await s.status()).toMatchObject(waiting);
      expect(await recheck()).toMatchObject(waiting);

      s.worlds.oldAnswers = 0;
      const signIns = h.signIn.issued.length;
      expect(await recheck()).toMatchObject({
        state: "CONNECTED",
        problem: null,
        updateAvailable: false,
        searchByMeaning: true,
      });
      expect(h.signIn.issued).toHaveLength(signIns);
    },
  );

  it.each([429, 503])(
    "keeps the connection when worlds-api answers %i during the wait",
    async (status) => {
      await s.connect();
      s.worlds.latestVersion = "0.2.0";
      s.worlds.oldAnswers = 1_000;
      const handle = s.worlds.handle.bind(s.worlds);
      let activations = 0;
      s.worlds.handle = async (req, url) =>
        url.pathname.endsWith("/activate") && ++activations > 1
          ? Response.json({ error: { code: "RATE_LIMITED" } }, { status })
          : handle(req, url);
      const res = await s.connect();
      expect(res).toMatchObject({
        status: 200,
        body: {
          connection: { state: "CONNECTED", problem: { code: UPDATING } },
        },
      });
      expect(activations).toBe(2);
    },
  );

  it("reports a new Worker that stops answering", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1;
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = (req, url) => {
      if (s.worlds.oldAnswers === 0) s.worlds.unreachable = 1_000;
      return handle(req, url);
    };
    expect((await s.connect()).body.error.code).toBe(
      "CLOUDFLARE_WORKER_UNREACHABLE",
    );
  });

  it("keeps the notice when the setup is cut off during the wait", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1_000;
    const handle = s.worlds.handle.bind(s.worlds);
    const during: unknown[] = [];
    s.worlds.handle = async (req, url) => {
      if (url.pathname.endsWith("/activate")) {
        const [row] = h.rows("SELECT * FROM cloudflare_connections");
        during.push((row as { problem: string | null }).problem);
        // Cut off after the first answer: nothing can be saved any more.
        if (during.length === 2) cutOff();
      }
      return handle(req, url);
    };
    const cutOff = () =>
      h.run(
        "UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01'",
      );
    await s.connect();
    expect(during).toEqual([null, UPDATING]);
    const waiting = { state: "CONNECTED", problem: { code: UPDATING } };
    expect(await s.status()).toMatchObject(waiting);
    expect(await recheck()).toMatchObject(waiting);
    s.worlds.oldAnswers = 0;
    expect((await recheck()).problem).toBeNull();
  });

  it("does not call an account updating when its disconnect was cut off", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1_000;
    await s.connect();
    s.worlds.loseAnswer = true;
    expect((await h.call("DELETE", CLOUDFLARE)).status).toBe(502);
    expect(s.worlds.connections[0]!.state).toBe("disconnected");
    expect((await s.status()).state).toBe("SETTING_UP");
    h.run("UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01'");
    expect((await s.status()).problem!.code).toBe(
      "CLOUDFLARE_SETUP_INTERRUPTED",
    );
  });

  it("does not keep an earlier notice when the next setup is cut off", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1_000;
    await s.connect();
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = (req, url) => {
      if (url.pathname.endsWith("/activate")) {
        h.run(
          "UPDATE cloudflare_connections SET setup_expire_time = '2026-01-01'",
        );
        s.worlds.unreachable = 1;
      }
      return handle(req, url);
    };
    await s.connect();
    expect((await s.status()).problem!.code).toBe(
      "CLOUDFLARE_SETUP_INTERRUPTED",
    );
  });

  it.each([429, 503])(
    "answers with what it saved when the check after it gets %i",
    async (status) => {
      await s.connect();
      s.worlds.connections[0]!.worlds.push("w_1", "w_2");
      s.worlds.latestVersion = "0.2.0";
      s.worlds.oldAnswers = 1_000;
      const handle = s.worlds.handle.bind(s.worlds);
      s.worlds.handle = async (req, url) =>
        req.method === "GET"
          ? Response.json({ error: { code: "RATE_LIMITED" } }, { status })
          : handle(req, url);
      const saved = {
        state: "CONNECTED",
        problem: { code: UPDATING },
        worldCount: 2,
        searchByMeaning: true,
        updateAvailable: true,
        databaseBytes: null,
      };
      const res = await s.connect();
      expect(res).toMatchObject({ status: 200, body: { connection: saved } });
      expect(await recheck()).toMatchObject(saved);
      s.worlds.oldAnswers = 0;
      const done = { problem: null, worldCount: 2, updateAvailable: false };
      expect(await recheck()).toMatchObject(done);
      // Without a change before it, there is nothing to answer with.
      expect((await h.call("GET", CLOUDFLARE)).status).toBe(502);
    },
  );

  it("asks a last time when the wait is over, not a pause earlier or later", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1_000;
    Object.assign(ACTIVATION, { waitMs: 500, retryMs: 400, maxRetryMs: 2_000 });
    const times: number[] = [];
    const handle = s.worlds.handle.bind(s.worlds);
    s.worlds.handle = (req, url) => {
      if (url.pathname.endsWith("/activate")) times.push(Date.now());
      return handle(req, url);
    };
    await s.connect();
    expect(times).toHaveLength(3);
    expect(times[2]! - times[0]!).toBeGreaterThanOrEqual(480);
    expect(times[2]! - times[0]!).toBeLessThan(950);
  });

  it("does not wait when nothing changed", async () => {
    await s.connect();
    const count = countActivations();
    expect((await s.connect()).body.connection.problem).toBeNull();
    expect(count.of).toBe(1);
  });

  it("offers an update to a connection from before, without a notice", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1;
    const connection = { problem: null, updateAvailable: true };
    expect(await s.status()).toMatchObject(connection);
    expect(await recheck()).toMatchObject(connection);
  });

  it("asks less and less often", async () => {
    await s.connect();
    s.worlds.latestVersion = "0.2.0";
    s.worlds.oldAnswers = 1_000;
    // The real times, a hundred times as fast.
    Object.assign(ACTIVATION, { waitMs: 600, retryMs: 30, maxRetryMs: 120 });
    const count = countActivations();
    await s.connect();
    expect(count.of).toBeGreaterThan(3);
    expect(count.of).toBeLessThanOrEqual(9);
  });
});
