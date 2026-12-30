import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  deleteAccount,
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

const send: Send = (path, init) => fetch(API + path, init);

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
  const imported = await fetch(
    `${DATA}/worlds/${world.id}/import`,
    request("POST", { data, contentType: "application/n-triples" }, key),
  );
  expect(imported.status).toBe(200);
  return world.id;
}

describe.skipIf(!url || !secret || !domain)("a real new account", () => {
  it("signs up by email, serves an agent and is deleted", async () => {
    const email = `e2e-${randomUUID()}@${domain}`;
    const token = await signUp(send, mailbox(url!, secret!), email);
    try {
      expect(
        (await send("/v1/users/me", request("GET", undefined, token))).ok,
      ).toBe(true);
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
      }
    } finally {
      await deleteAccount(send, token);
    }
    const after = await send("/v1/users/me", request("GET", undefined, token));
    expect(after.status).toBe(401);
  });
});
