import { expect, it } from "vitest";
import {
  api,
  requestFromCall,
  state,
  useWorldsHarness,
} from "./helpers/worlds-harness";
import { searchInput } from "../src/routes/mcp-search";

const h = useWorldsHarness();
const filter = {
  include: { subjects: ["urn:s"], predicates: ["urn:p"] },
  exclude: { graphs: ["urn:g"] },
};

it("forwards MCP filters unchanged and preserves the unfiltered request", async () => {
  const headers = {
    authorization: `Bearer ${h.sessionToken}`,
    "content-type": "application/json",
  };
  const created = await api(
    "/v1/worlds",
    {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "Search" }),
    },
    h.env,
  );
  expect(created.status).toBe(201);
  const worldId = state.lastCreatedWorldId;
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  const bodies: unknown[] = [];
  h.worldsApiMock.mockImplementation(async (input, init) => {
    const req = requestFromCall(input, init);
    if (req.url.endsWith(`/worlds/${worldId}/search`)) {
      bodies.push(await req.json());
      return Response.json({ mode: "keyword", results: [] });
    }
    return normal(input, init);
  });
  for (const options of [{ filter, minScore: 0, limit: 100 }, {}]) {
    const response = await api(
      "/mcp",
      {
        method: "POST",
        headers: { ...headers, accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "wazoo_search_worlds",
            arguments: { worldId, query: "notes", ...options },
          },
        }),
      },
      h.env,
    );
    expect(await response.text()).toContain("keyword");
  }
  expect(bodies).toEqual([
    { query: "notes", filter, minScore: 0, limit: 100 },
    { query: "notes", limit: 10 },
  ]);
});

it("validates search bounds before calling Worlds API", () => {
  const base = { worldId: "w_00000000000000000000000001", query: "notes" };
  expect(
    searchInput.safeParse({ ...base, limit: 1, minScore: 1 }).success,
  ).toBe(true);
  for (const options of [
    { worldId: "../other" },
    { limit: 0 },
    { limit: 101 },
    { limit: 1.5 },
    { minScore: -1 },
    { minScore: 1.1 },
    { filter: { include: { graphs: Array(1001).fill("urn:g") } } },
    { filter: { exclude: { subject: ["urn:s"] } } },
  ]) {
    expect(searchInput.safeParse({ ...base, ...options }).success).toBe(false);
  }
});
