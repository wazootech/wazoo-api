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
  it("provisions a world and writes exact facts with temporary write-only keys", async () => {
    const created = await call("wazoo_create_world", { name: "Research" });
    expect(created.result.content[0].text).toContain("Research");
    const worldId = state.lastCreatedWorldId;
    const queries: string[] = [];
    const grants: unknown[] = [];
    const revoked: string[] = [];
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      const path = new URL(req.url).pathname;
      if (req.method === "DELETE") {
        revoked.push(path);
        return new Response(null, { status: 204 });
      }
      if (path === "/api-keys") {
        grants.push(await req.json());
        return Response.json(
          { uid: "mcp-key", token: "test" },
          { status: 201 },
        );
      }
      expect(path).toBe(`/worlds/${worldId}/sparql`);
      expect(req.headers.get("authorization")).toBe("Bearer test");
      queries.push(((await req.json()) as { query: string }).query);
      if (queries.length === 4)
        return Response.json(
          {
            error: {
              code: "SHACL_VIOLATION",
              message: "Required property missing",
            },
          },
          { status: 422 },
        );
      return Response.json({ updated: true });
    });
    expect(
      (await call("wazoo_update_quad", { worldId, ...quad })).result.isError,
    ).toBeFalsy();
    expect(
      (
        await call("wazoo_delete_quad", {
          worldId,
          ...quad,
          object: { iri: "urn:gregory" },
          graph: "urn:work",
        })
      ).result.isError,
    ).toBeFalsy();
    const replacement = await call("wazoo_update_quad", {
      worldId,
      ...quad,
      previousObject: "Ethan",
      object: "Gregory",
    });
    expect(replacement.result.isError).toBeFalsy();
    expect(queries).toEqual([
      `INSERT DATA { <urn:ethan> <urn:name> ${JSON.stringify(quad.object)} . }`,
      "DELETE DATA { GRAPH <urn:work> { <urn:ethan> <urn:name> <urn:gregory> . } }",
      'DELETE { <urn:ethan> <urn:name> "Ethan" . } INSERT { <urn:ethan> <urn:name> "Gregory" . } WHERE { <urn:ethan> <urn:name> "Ethan" . }',
    ]);
    expect(grants).toHaveLength(3);
    for (const grant of grants)
      expect(grant).toMatchObject({
        scopes: ["data:write"],
        worldId,
        namespace: expect.any(String),
        ttlSeconds: 300,
      });
    const violation = await call("wazoo_delete_quad", { worldId, ...quad });
    expect(violation.result.isError).toBe(true);
    expect(violation.result.content[0].text).toContain("SHACL_VIOLATION");
    expect(revoked).toEqual(Array(4).fill("/api-keys/mcp-key"));
  });
  it("rejects invalid terms and unowned worlds before minting a key", async () => {
    const worldId = "w_00000000000000000000000000";
    for (const subject of [
      "urn:ethan",
      "urn:x> . } DROP ALL #",
      "urn:x\\u003e",
    ]) {
      const res = await call("wazoo_update_quad", {
        worldId,
        ...quad,
        subject,
      });
      expect(res.error ?? res.result.isError).toBeTruthy();
    }
    expect(h.worldsApiMock).not.toHaveBeenCalled();
  });
});
