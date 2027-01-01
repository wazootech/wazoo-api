import { useMcpTools } from "./helpers/mcp-tools";
import { claimPreview } from "../src/lib/mcp-tokens";
import { describe, expect, it } from "vitest";
import { requestFromCall, state } from "./helpers/worlds-harness";

describe("MCP writes", () => {
  const { h, rpc, call, prepare, confirm } = useMcpTools();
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
      expect(read.result.tools).toHaveLength(4);
      const denied = await call("wazoo_create_world", { name: "Denied" });
      expect(denied.error ?? denied.result.isError).toBeTruthy();
      expect(h.worldsApiMock).not.toHaveBeenCalled();
    } finally {
      await h.env.DB.prepare(
        "UPDATE platform_api_tokens SET scope = 'worlds.read worlds.write worlds.delete'",
      ).run();
    }
  });
  async function create() {
    const { token } = await prepare("wazoo_create_world", { name: "Research" });
    expect((await confirm(token)).result.isError).toBeFalsy();
    return state.lastCreatedWorldId;
  }
  it("previews a schema and description, imports only on confirmation, and rejects a replay", async () => {
    const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
    let data = "";
    let revoked = false;
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      if (req.method === "DELETE" && req.url.endsWith("/api-keys/key-1")) {
        revoked = true;
        return new Response(null, { status: 204 });
      }
      if (req.url.endsWith("/import")) {
        expect(req.headers.get("authorization")).toBe("Bearer wzw_test-key");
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
    expect(revoked).toBe(true);
    expect(
      (await call("wazoo_list_worlds", {})).result.content[0].text,
    ).toContain("Notes");
    expect((await confirm(p.token)).result.content[0].text).toMatch(
      /already used/i,
    );
  });
  it("rejects expired and foreign previews before dispatch", async () => {
    const { token } = await prepare("wazoo_create_world", { name: "Research" });
    // The preview counts worlds, which asks worlds-api which ones are deleted.
    h.worldsApiMock.mockClear();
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
  it("revokes a write grant minted during suspension before dispatch", async () => {
    const worldId = await create();
    const paths: string[] = [];
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      const path = new URL(req.url).pathname;
      paths.push(path);
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      if (path === "/api-keys") {
        const { scopes } = (await req.json()) as { scopes: string[] };
        const write = scopes.includes("data:write");
        if (write)
          await h.env.DB.prepare(
            "UPDATE worlds SET state='suspended' WHERE world_id=?",
          )
            .bind(worldId)
            .run();
        return Response.json(
          { uid: write ? "late" : "reader", token: "temp" },
          { status: 201 },
        );
      }
      return Response.json({
        revision: "v1",
        added: [],
        removed: [],
        violations: [],
      });
    });
    const { token } = await prepare("wazoo_update_quad", { worldId, ...quad });
    const result = await confirm(token);
    expect(result.result.isError).toBe(true);
    expect(paths.filter((path) => path.endsWith("/mcp"))).toHaveLength(1);
    expect(paths).toContain("/api-keys/late");
    expect((await confirm(token)).result.content[0].text).toMatch(
      /already used/i,
    );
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
