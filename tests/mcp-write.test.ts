import { claimPreview } from "../src/lib/mcp-tokens";
import { describe, expect, it } from "vitest";
import {
  api,
  requestFromCall,
  state,
  useWorldsHarness,
} from "./helpers/worlds-harness";

describe("MCP writes", () => {
  const h = useWorldsHarness();
  async function rpc(method: string, params: unknown = {}) {
    const res = await api(
      "/mcp",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      },
      h.env,
    );
    const raw = await res.text();
    expect(res.status, raw).toBe(200);
    return JSON.parse(
      raw.startsWith("{") ? raw : raw.split("data: ")[1].split("\n")[0],
    );
  }
  const call = (name: string, args: unknown) =>
    rpc("tools/call", { name, arguments: args });
  const quad = {
    subject: "urn:ethan",
    predicate: "urn:name",
    object: 'Ethan "E"\nSmith',
  };
  it("offers destructive tools only with worlds.write", async () => {
    const writes = [
      "wazoo_create_world",
      "wazoo_update_quad",
      "wazoo_delete_quad",
      "wazoo_delete_world",
      "wazoo_confirm",
    ];
    const list = await rpc("tools/list");
    for (const name of writes)
      expect(list.result.tools).toContainEqual(
        expect.objectContaining({
          name,
          annotations: expect.objectContaining({
            destructiveHint: true,
            idempotentHint: false,
            readOnlyHint: false,
          }),
        }),
      );
    await h.env.DB.prepare(
      "UPDATE platform_api_tokens SET scope = 'worlds.read'",
    ).run();
    try {
      const read = await rpc("tools/list");
      expect(read.result.tools).toHaveLength(3);
      const denied = await call("wazoo_create_world", { name: "Denied" });
      expect(denied.error ?? denied.result.isError).toBeTruthy();
      expect(h.worldsApiMock).not.toHaveBeenCalled();
    } finally {
      await h.env.DB.prepare(
        "UPDATE platform_api_tokens SET scope = 'worlds.read worlds.write'",
      ).run();
    }
  });
  const confirm = (token: string) => call("wazoo_confirm", { token });
  async function prepare(name: string, args: unknown) {
    const result = await call(name, args);
    expect(result.result.isError, result.result.content[0].text).toBeFalsy();
    return JSON.parse(result.result.content[0].text);
  }
  async function create() {
    const { token } = await prepare("wazoo_create_world", { name: "Research" });
    expect((await confirm(token)).result.isError).toBeFalsy();
    return state.lastCreatedWorldId;
  }
  it("previews a schema and description, imports only on confirmation, and rejects a replay", async () => {
    const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
    let data = "";
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      if (req.url.endsWith("/import")) {
        const body = (await req.json()) as { source: string; data: string };
        expect(body.source).toBe("mcp");
        data = body.data;
        return Response.json({ ok: true });
      }
      return normal(input, init);
    });
    const p = await prepare("wazoo_create_world", {
      name: "Research",
      description: "Notes",
      schema: [
        {
          subject: "urn:person",
          predicate: "http://www.w3.org/ns/shacl#targetClass",
          object: { iri: "urn:Person" },
        },
      ],
    });
    expect(p.added[0]).toContain("https://wazoo.dev/ns/worlds#shapes");
    expect(h.worldsApiMock).not.toHaveBeenCalled();
    const bad = await call("wazoo_confirm", {
      token: p.token,
      name: "Changed",
    });
    expect(bad.error ?? bad.result.isError).toBeTruthy();
    expect((await confirm(p.token)).result.isError).toBeFalsy();
    expect(data).toBe(p.added[0]);
    expect(
      (await call("wazoo_list_worlds", {})).result.content[0].text,
    ).toContain("Notes");
    expect((await confirm(p.token)).result.content[0].text).toMatch(
      /already used/i,
    );
  });
  it("rejects expired and foreign previews before dispatch", async () => {
    const { token } = await prepare("wazoo_create_world", { name: "Research" });
    const row = await h.env.DB.prepare(
      "SELECT client_uid FROM mcp_changes WHERE used_at IS NULL LIMIT 1",
    ).first<{ client_uid: string }>();
    await expect(
      claimPreview(
        {
          env: h.env,
          userUid: "foreign",
          clientUid: row!.client_uid,
          waitUntil: () => {},
        },
        token,
      ),
    ).rejects.toThrow(/invalid/i);
    await h.env.DB.prepare(
      "UPDATE mcp_changes SET expires_at=0 WHERE used_at IS NULL",
    ).run();
    expect((await confirm(token)).result.content[0].text).toMatch(/expired/i);
    expect(h.worldsApiMock).not.toHaveBeenCalled();
  });
  it("claims a preview once across concurrent confirmations", async () => {
    const { token } = await prepare("wazoo_create_world", {
      name: "Concurrency",
    });
    const results = await Promise.all([confirm(token), confirm(token)]);
    expect(results.filter((r) => r.result.isError)).toHaveLength(1);
    expect(
      results.find((r) => r.result.isError).result.content[0].text,
    ).toMatch(/already used/);
  });
  it("uses read keys for previews, blocks violations, and rejects stale changes", async () => {
    const worldId = await create();
    const grants: string[][] = [];
    const requests: unknown[] = [];
    let violations: unknown[] = [];
    let stale = false;
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      if (req.url.endsWith("/api-keys")) {
        const grant = (await req.json()) as {
          scopes: string[];
          worldId: string;
        };
        expect(grant.worldId).toBe(worldId);
        grants.push(grant.scopes);
        return Response.json({ uid: "temp", token: "test" }, { status: 201 });
      }
      expect(req.url).toContain(`/worlds/${worldId}/mcp`);
      const body = (await req.json()) as { revision?: string };
      requests.push(body);
      if (!body.revision)
        return Response.json({
          revision: "v1",
          added: [],
          removed: [],
          violations,
        });
      if (stale)
        return Response.json(
          {
            error: {
              code: "CONCURRENT_WRITES",
              message: "Prepare a new preview.",
            },
          },
          { status: 409 },
        );
      return Response.json({
        deletedAt: "2026-12-18T00:00:00Z",
        expireAt: "2027-01-17T00:00:00Z",
      });
    });
    const args = { worldId, ...quad };
    violations = [{ message: "missing name" }];
    const blocked = await prepare("wazoo_delete_quad", args);
    expect(blocked.violations).toEqual(violations);
    expect(blocked.token).toBeUndefined();
    violations = [];
    const p = await prepare("wazoo_update_quad", args);
    stale = true;
    expect((await confirm(p.token)).result.content[0].text).toMatch(
      /new preview/,
    );
    expect(requests[2]).toEqual({
      revision: "v1",
      change: { kind: "update", ...quad },
    });
    expect(grants).toEqual([
      ["data:read"],
      ["data:read"],
      ["data:read", "data:write"],
    ]);
    stale = false;
    const drop = await prepare("wazoo_delete_world", { worldId });
    expect((await confirm(drop.token)).result.isError).toBeFalsy();
    expect(
      await h.env.DB.prepare("SELECT state FROM worlds WHERE world_id=?")
        .bind(worldId)
        .first(),
    ).toMatchObject({ state: "deleted" });
    expect(
      await h.env.DB.prepare(
        "SELECT source FROM mcp_changes WHERE world_id=? AND applied_at IS NOT NULL",
      )
        .bind(worldId)
        .first(),
    ).toMatchObject({ source: "mcp" });
  });
  it("rejects invalid terms and unowned worlds before key issuance", async () => {
    for (const subject of [
      "urn:ethan",
      "urn:x> . } DROP ALL #",
      "urn:x\\u003e",
    ]) {
      const res = await call("wazoo_update_quad", {
        worldId: "w_00000000000000000000000000",
        ...quad,
        subject,
      });
      expect(res.error ?? res.result.isError).toBeTruthy();
    }
    expect(h.worldsApiMock).not.toHaveBeenCalled();
  });
});
