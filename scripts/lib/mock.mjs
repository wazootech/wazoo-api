/**
 * In-memory stand-in for the three deployed services, used by --dry-run and by
 * the script tests. It covers only the routes the operational scripts call and
 * throws on anything else; it never touches the network. Success statuses match
 * src/routes, but it does not prove the deployed contract.
 */
export const MOCK_ADMIN_TOKEN = "wzp_mock-admin";
const MOCK_WORLD_TOKEN = "wzw_mock-world";
const OPENAPI = { openapi: "3.1.0", paths: { "/health": {} }, info: { title: "Mock API" } };

const reply = (status, body = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

const PUBLIC = {
  "/health": { status: "ok" },
  "/api/health": { status: "ok" },
  "/ready": { status: "ready" },
  "/openapi.json": OPENAPI,
};

// Control plane collections: users, the world list and platform tokens.
function account(state, { method, path, email, body }) {
  switch (`${method} ${path}`) {
    case "GET /v1/users/me":
      return email ? reply(200, { user: { uid: "user-mock", email } }) : reply(400);
    case "GET /v1/worlds":
      return reply(200, { worlds: [...state.worlds.values()] });
    case "POST /v1/worlds": {
      if (!body || "worldId" in body) return reply(400);
      const id = `w_1${String(state.worlds.size + 1).padStart(25, "0")}`;
      state.worlds.set(id, { id, displayName: body.displayName });
      return reply(201, { world: state.worlds.get(id) });
    }
    case "GET /v1/auth/api-tokens":
      return reply(200, { tokens: [] });
    case "GET /v1/auth/api-tokens/validate":
      return reply(200, { exp: 1893456000 });
  }
}

// Control plane routes under one world. Deletes are soft, as in production.
function worldAdmin(state, { method, path, body }) {
  const [, id, rest] = path.match(/^\/v1\/worlds\/([^/]+)(.*)$/) ?? [];
  if (!id) return;
  const world = state.worlds.get(id);
  if (!world) return reply(404);
  switch (`${method} ${rest}`) {
    case "PATCH ":
      Object.assign(world, body.world);
      return reply(200, { world });
    case "GET ":
    case "DELETE ":
    case "POST /undelete":
      return reply(200, { world });
    case "POST /auth/tokens":
      return reply(201, { token: { uid: "token-mock", token: MOCK_WORLD_TOKEN } });
    case "DELETE /auth/tokens/token-mock":
      return reply(200);
    case "POST /usage":
      return reply(201, { accepted: true });
    case "GET /usage":
    case "GET /limits":
    case "GET /billing":
      return reply(200);
  }
}

function sparql(quads, query) {
  const [, s, p, o] = query.match(/<([^>]+)> <([^>]+)> (?:<([^>]+)>|\?name)/);
  const hits = quads.filter((q) => q.subject === s && q.predicate === p);
  if (query.startsWith("ASK")) return { boolean: hits.some((q) => q.object === o) };
  return { results: { bindings: hits.map((q) => ({ name: { value: q.object } })) } };
}

// Data plane routes: they answer from what the script imported earlier.
function worldData(state, { method, path, format, body }) {
  const [, id, action] = path.match(/^\/worlds\/([^/]+)\/(\w+)$/) ?? [];
  if (!state.worlds.has(id)) return id && reply(404);
  const { chunks, quads } = state;
  switch (`${method} ${action}`) {
    case "POST import": {
      const isText = body.contentType === "text/plain";
      const rows = isText ? body.data.split("\n") : JSON.parse(body.data);
      (isText ? chunks : quads).push(...rows);
      const count = { chunks: 0, quads: 0, [isText ? "chunks" : "quads"]: rows.length };
      return reply(200, { imported: count });
    }
    case "GET export":
      return format === "text/plain" ? reply(200, chunks.join("\n")) : reply(200, { quads });
    case "POST search":
      return reply(200, { results: chunks.filter((c) => c.includes(body.query)) });
    case "POST sparql":
      return reply(200, sparql(quads, body.query));
  }
}

/** Returns a `fetch` replacement with its own empty state. */
export function createMockFetch() {
  const state = { worlds: new Map(), chunks: [], quads: [] };
  return async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const path = url.pathname;
    if (method === "GET" && PUBLIC[path]) return reply(200, PUBLIC[path]);
    if (url.hostname.startsWith("console.") && path === "/worlds") return reply(302, "");
    const isAdminRoute = path.startsWith("/v1/");
    const token = isAdminRoute ? MOCK_ADMIN_TOKEN : MOCK_WORLD_TOKEN;
    if (new Headers(init.headers).get("authorization") !== `Bearer ${token}`) return reply(401);
    const { email, format } = Object.fromEntries(url.searchParams);
    const request = { method, path, email, format, body: init.body && JSON.parse(init.body) };
    const response = isAdminRoute
      ? (account(state, request) ?? worldAdmin(state, request))
      : worldData(state, request);
    if (!response) throw new Error(`Mock has no route for ${method} ${path}`);
    return response;
  };
}
