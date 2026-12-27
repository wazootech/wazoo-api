import { expect, it } from "vitest";
import {
  api,
  requestFromCall,
  state,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const h = useWorldsHarness();

function post(path: string, body: unknown) {
  return api(
    path,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${h.sessionToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    },
    h.env,
  );
}

async function mcp<T>(method: string, params?: unknown): Promise<T> {
  const response = await post("/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  });
  const body = await response.text();
  const json = body.match(/^data: (.*)$/m)?.[1] ?? body;
  return (JSON.parse(json) as { result: T }).result;
}

/** Runs a query that worlds-api answers with this body and these headers. */
async function query(answer: unknown, headers: Record<string, string> = {}) {
  const created = await post("/v1/worlds", { displayName: "Research" });
  expect(created.status).toBe(201);
  const worldId = state.lastCreatedWorldId;
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  h.worldsApiMock.mockImplementation(async (input, init) =>
    requestFromCall(input, init).url.endsWith(`/worlds/${worldId}/sparql`)
      ? Response.json(answer, { headers })
      : normal(input, init),
  );
  return mcp("tools/call", {
    name: "wazoo_sparql_query",
    arguments: { worldId, query: "SELECT ?s WHERE { ?s a <urn:Task> }" },
  });
}

const answer = {
  head: { vars: ["s"] },
  results: { bindings: [{ s: { type: "uri", value: "urn:task-1" } }] },
};
const json = { type: "text", text: JSON.stringify(answer, null, 2) };

it("gives agents the query rules that keep results right", async () => {
  const { tools } = await mcp<{
    tools: { name: string; description: string }[];
  }>("tools/list");
  const text = tools.find(
    ({ name }) => name === "wazoo_sparql_query",
  )?.description;

  // Without BIND, a UNION of known subjects loses which row is whose.
  expect(text).toContain("BIND(<item> AS ?s)");
  // MINUS without a shared variable removes nothing.
  expect(text).toContain("use MINUS with a shared variable");
  // An agent has to know that a second text can follow the JSON.
  expect(text).toContain("a second text after the JSON says so");
  // Some MCP clients cut a description at 2,048 characters.
  expect(text?.length).toBeLessThan(2048);
});

it("adds nothing to a complete answer", async () => {
  expect(await query(answer)).toEqual({ content: [json] });
  expect(await query(answer, { "X-Results-Truncated": "false" })).toEqual({
    content: [json],
  });
});

it("says after the unchanged JSON that rows are missing, and what to do", async () => {
  expect(await query(answer, { "X-Results-Truncated": "true" })).toEqual({
    content: [
      json,
      {
        type: "text",
        text: expect.stringMatching(/^INCOMPLETE: .*LIMIT.*OFFSET.*ORDER BY/),
      },
    ],
  });
});
