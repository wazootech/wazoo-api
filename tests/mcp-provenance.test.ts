import { beforeEach, expect, it } from "vitest";
import {
  api,
  useWorldsHarness,
  requestFromCall,
  state,
  ADMIN_TOKEN,
} from "./helpers/worlds-harness";

const h = useWorldsHarness();
const fact = {
  factId: "fact-1",
  subject: "urn:person",
  predicate: "urn:name",
  object: "Ada",
};
let worldId: string;
function post(path: string, token: string, body: unknown) {
  return api(
    path,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    },
    h.env,
  );
}
beforeEach(async () => {
  const created = await post("/v1/worlds", h.sessionToken, {
    displayName: "Research",
  });
  expect(created.status).toBe(201);
  worldId = state.lastCreatedWorldId;
  h.worldsApiMock.mockClear();
});
async function lookup(
  token = h.sessionToken,
  options: Record<string, unknown> = {},
) {
  const res = await post("/mcp", token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "wazoo_get_provenance",
      arguments: { worldId, subject: fact.subject, ...options },
    },
  });
  const raw = await res.text();
  expect(res.status, raw).toBe(200);
  return JSON.parse(
    raw.startsWith("{") ? raw : raw.split("data: ")[1].split("\n")[0],
  ).result;
}
function respond(body: unknown, status = 200) {
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  const queries: unknown[] = [];
  h.worldsApiMock.mockImplementation(async (input, init) => {
    const req = requestFromCall(input, init);
    if (req.url.endsWith(`/worlds/${worldId}/provenance`)) {
      expect(req.method).toBe("POST");
      expect(req.headers.get("authorization")).toBe("Bearer wzw_test-key");
      queries.push(await req.json());
      return Response.json(body, { status });
    }
    return normal(input, init);
  });
  return queries;
}
it("returns the recorded writer and time and forwards predicate and limit", async () => {
  const body = {
    records: [
      {
        ...fact,
        type: "write",
        writerKeyId: "writer",
        time: "2026-01-01T00:00:00Z",
        source: "import",
      },
    ],
  };
  const queries = respond(body);
  const options = { predicate: fact.predicate, limit: 100 };
  const result = await lookup(h.sessionToken, options);
  expect(JSON.parse(result.content[0].text)).toEqual(body);
  expect(queries).toEqual([{ subject: fact.subject, ...options }]);
});
it("preserves a fact without recorded history", async () => {
  const body = { records: [fact] };
  const queries = respond(body);
  const result = await lookup();
  expect(JSON.parse(result.content[0].text)).toEqual(body);
  expect(queries).toEqual([{ subject: fact.subject }]);
});
it("points to the console when provenance is disabled", async () => {
  respond(
    {
      error: {
        code: "PROVENANCE_NOT_ENABLED",
        message:
          "Turn on provenance for this world (PATCH /worlds/{worldId}) before reading it",
      },
    },
    409,
  );
  const result = await lookup();
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("PROVENANCE_NOT_ENABLED");
  expect(result.content[0].text).toContain("https://console.wazoo.dev");
  expect(result.content[0].text).not.toContain("PATCH");
});
it("rejects a different owner before minting a key", async () => {
  const login = await post("/v1/auth/workos", ADMIN_TOKEN, {
    email: "other@example.com",
    ageConfirmed: true,
    country: "US",
  });
  expect(login.status).toBe(201);
  const { token } = (await login.json()) as { token: string };
  const result = await lookup(token);
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toBe("World not found");
  expect(h.worldsApiMock).not.toHaveBeenCalled();
});
