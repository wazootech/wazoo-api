import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  deleteAccount,
  ensureDeleted,
  expectJson,
  request,
  signUp,
  type Send,
} from "./account";
import { askAgent } from "./agent";
import { mailbox } from "./mailbox";

const API = process.env.E2E_API_URL ?? "https://api.wazoo.dev";
const DATA = process.env.E2E_DATA_URL ?? "https://data.wazoo.dev";
const {
  E2E_MAILBOX_URL: url,
  E2E_MAILBOX_TOKEN: secret,
  E2E_MAILBOX_DOMAIN: domain,
  ANTHROPIC_API_KEY: agentKey,
} = process.env;

/** Without a limit, one stuck request would use up the time to clean up. */
const limited = (url: string, init: RequestInit) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
const send: Send = (path, init) => limited(API + path, init);

/** A new World holding one made-up word that a model can't guess. */
async function worldWith(token: string, word: string) {
  const { world } = await expectJson<{ world: { id: string } }>(
    await send(
      "/v1/worlds",
      request("POST", { displayName: "e2e agent" }, token),
    ),
    201,
  );
  const minted = await send(
    `/v1/worlds/${world.id}/auth/tokens`,
    request("POST", { name: "e2e", ttlSeconds: 600 }, token),
  );
  const key = (await expectJson<{ token: { token: string } }>(minted, 201))
    .token.token;
  const data = `<urn:e2e:lamp> <http://www.w3.org/2000/01/rdf-schema#label> "${word}" .`;
  const imported = await limited(
    `${DATA}/worlds/${world.id}/import`,
    request("POST", { data, contentType: "application/n-triples" }, key),
  );
  expect(imported.status).toBe(200);
  return world.id;
}

describe.skipIf(!url)("a real new account", () => {
  it("signs up by email, serves an agent and is deleted", async () => {
    // Skipping here would make a half-finished setup look like a pass.
    if (!url || !secret || !domain) {
      throw new Error("set E2E_MAILBOX_TOKEN and E2E_MAILBOX_DOMAIN too");
    }
    const email = `e2e+${randomUUID()}@${domain}`;
    const token = await signUp(send, mailbox(url, secret), email);
    // Unlike `finally`, this also runs when the test runs out of time.
    onTestFinished(() => ensureDeleted(send, token));

    const me = () => send("/v1/users/me", request("GET", undefined, token));
    expect((await me()).status).toBe(200);
    if (agentKey) {
      const word = `zorble${randomUUID().slice(0, 8)}`;
      const world = await worldWith(token, word);
      const { answer, tools } = await askAgent(
        `${API}/mcp`,
        token,
        `In the world ${world}, what is the label of <urn:e2e:lamp>? Answer with the label only.`,
      );
      expect(tools.length).toBeGreaterThan(0);
      expect(answer).toContain(word);
    } else {
      console.warn("ANTHROPIC_API_KEY is not set: the agent was not tested");
    }
    await deleteAccount(send, token);
    expect((await me()).status).toBe(401);
  });
});
