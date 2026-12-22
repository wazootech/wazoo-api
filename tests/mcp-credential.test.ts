import { describe, expect, it } from "vitest";
import {
  api,
  requestFromCall,
  state,
  useWorldsHarness,
} from "./helpers/worlds-harness";
import {
  runSearchWorlds,
  runSparqlQuery,
  type McpDeps,
} from "../src/lib/mcp-worlds";

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("MCP data-plane credential lifetime", () => {
  const h = useWorldsHarness();

  /** An owned world, and a data plane that answers its call with `reply`. */
  async function setup(reply: () => Response) {
    const created = await api(
      "/v1/worlds",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ displayName: "MCP Credential World" }),
      },
      h.env,
    );
    expect(created.status).toBe(201);
    const worldId = state.lastCreatedWorldId;
    const row = await h.env.DB.prepare(
      "SELECT user_uid FROM worlds WHERE world_id = ?",
    )
      .bind(worldId)
      .first<{ user_uid: string }>();
    const events: string[] = [];
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      const { pathname } = new URL(req.url);
      if (pathname === "/api-keys" && req.method === "POST") {
        return json({ uid: "key-mcp", token: "wzw_scoped-key" }, 201);
      }
      if (req.method === "DELETE") {
        events.push("revoke");
        return new Response(null, { status: 204 });
      }
      events.push("call started");
      await new Promise((resolve) => setTimeout(resolve, 10));
      events.push("call answered");
      return reply();
    });
    const pending: Promise<unknown>[] = [];
    const deps: McpDeps = {
      env: h.env,
      userUid: row!.user_uid,
      waitUntil: (promise) => void pending.push(promise),
    };
    const settle = () => Promise.all(pending);
    return { worldId, deps, events, settle };
  }

  it("fails before minting when the data plane URL is missing", async () => {
    const t = await setup(() => json({}, 200));
    h.worldsApiMock.mockClear();
    const deps = { ...t.deps, env: { ...t.deps.env, WORLDS_API_URL: "" } };
    await expect(
      runSearchWorlds(deps, { worldId: t.worldId, query: "x" }),
    ).rejects.toThrow("World service unavailable");
    expect(h.worldsApiMock).not.toHaveBeenCalled();
  });

  const AFTER_CALL = ["call started", "call answered", "revoke"];

  it("revokes the key only after the data call answers", async () => {
    const t = await setup(() => json({ results: [] }, 200));
    await runSearchWorlds(t.deps, { worldId: t.worldId, query: "x" });
    await t.settle();
    expect(t.events).toEqual(AFTER_CALL);
  });

  it("reports a refused query as an error and still revokes", async () => {
    const t = await setup(() =>
      json({ error: { code: "PERMISSION_DENIED", message: "no write" } }, 403),
    );
    await expect(
      runSparqlQuery(t.deps, {
        worldId: t.worldId,
        query: "INSERT DATA { <urn:a> <urn:b> <urn:c> }",
      }),
    ).rejects.toThrow("PERMISSION_DENIED no write");
    await t.settle();
    expect(t.events).toEqual(AFTER_CALL);
  });

  it("revokes when the data plane cannot be reached", async () => {
    const t = await setup(() => {
      throw new Error("network down");
    });
    await expect(
      runSearchWorlds(t.deps, { worldId: t.worldId, query: "x" }),
    ).rejects.toThrow("network down");
    await t.settle();
    expect(t.events).toEqual(AFTER_CALL);
  });
});
