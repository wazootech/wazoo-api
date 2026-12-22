import type { Context } from "hono";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AppEnv } from "../src/env";
import type { Change } from "../src/lib/mcp-change";
import {
  ENV_ADMIN_TOKEN_SCOPES,
  SESSION_DEFAULT_SCOPES,
  TOKEN_DEFAULT_SCOPES,
} from "../src/lib/scopes";
import { confirm as apply, prepare as plan } from "../src/routes/mcp-apply";
import { MCP_SCOPES, useMcpTools } from "./helpers/mcp-tools";
import { api, requestFromCall, state } from "./helpers/worlds-harness";

const { h, rpc, call, prepare, confirm, setScope } = useMcpTools();
const WRITE = "worlds.read worlds.write";
const quad = { subject: "urn:a", predicate: "urn:b", object: "c" };
let worldId = "";
let delta = { added: [] as string[], removed: [] as string[] };
let gone = false;
let commits = 0;

beforeEach(async () => {
  const created = await prepare("wazoo_create_world", { name: "Research" });
  expect((await confirm(created.token)).result.isError).toBeFalsy();
  worldId = state.lastCreatedWorldId;
  [delta, gone, commits] = [{ added: [], removed: [] }, false, 0];
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  const notFound = () =>
    Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  h.worldsApiMock.mockImplementation(async (input, init) => {
    const req = requestFromCall(input, init);
    if (req.method === "GET" && gone) return notFound();
    if (!req.url.endsWith("/mcp")) return normal(input, init);
    if (gone) return notFound();
    if (((await req.json()) as { revision?: string }).revision) {
      commits++;
      return Response.json({
        deletedAt: "2026-12-18T00:00:00Z",
        expireAt: "2027-01-17T00:00:00Z",
      });
    }
    return Response.json({ revision: "v1", ...delta, violations: [] });
  });
});
afterEach(async () => {
  await setScope(MCP_SCOPES);
  await h.env.DB.prepare("DELETE FROM worlds").run();
});

const stateOf = () =>
  h.env.DB.prepare("SELECT state FROM worlds WHERE world_id=?")
    .bind(worldId)
    .first();

/** as calls the handlers directly, past tool registration. */
async function as(scope: string) {
  const token = await h.env.DB.prepare(
    "SELECT uid,user_uid FROM platform_api_tokens LIMIT 1",
  ).first<{ uid: string; user_uid: string }>();
  const auth = { scope, kind: "USER", userUid: token!.user_uid };
  const c = { env: h.env, get: () => auth } as unknown as Context<AppEnv>;
  const deps = {
    env: h.env,
    userUid: token!.user_uid,
    clientUid: token!.uid,
    waitUntil: () => {},
  };
  return {
    plan: (change: Change) => plan(c, deps, change),
    apply: (value: string) => apply(c, deps, value),
  };
}

it("keeps the scope out of every default set", () => {
  for (const set of [
    ENV_ADMIN_TOKEN_SCOPES,
    SESSION_DEFAULT_SCOPES,
    TOKEN_DEFAULT_SCOPES,
  ])
    expect(set.split(" ")).not.toContain("worlds.delete");
});

it("hides the delete tools and refuses them by name without the scope", async () => {
  await setScope(WRITE);
  const { result } = await rpc("tools/list");
  const names = result.tools.map((tool: { name: string }) => tool.name);
  expect(names).toContain("wazoo_update_quad");
  expect(names).toContain("wazoo_confirm");
  expect(names.join()).not.toContain("delete");
  for (const [name, args] of [
    ["wazoo_delete_quad", { worldId, ...quad }],
    ["wazoo_delete_world", { worldId }],
  ] as const) {
    const res = await call(name, args);
    expect(res.error ?? res.result.isError).toBeTruthy();
  }
});

const deletions: Extract<Change, { kind: "drop" | "delete" }>[] = [
  { kind: "drop", worldId: "" },
  { kind: "delete", worldId: "", ...quad },
];

it.each(deletions)(
  "rechecks the scope when preparing a $kind",
  async (change) => {
    const { plan } = await as(WRITE);
    await expect(plan({ ...change, worldId })).rejects.toThrow(/worlds.delete/);
  },
);

it.each(deletions)(
  "rechecks the scope when confirming a $kind",
  async (change) => {
    const preview = await (await as(MCP_SCOPES)).plan({ ...change, worldId });
    const { token } = preview as { token: string };
    await expect((await as(WRITE)).apply(token)).rejects.toThrow(
      /worlds.delete/,
    );
    expect(commits).toBe(0);
    expect(await stateOf()).toEqual({ state: "active" });
  },
);

it("refuses to confirm through MCP after the scope is lost", async () => {
  const { token } = await prepare("wazoo_delete_world", { worldId });
  await setScope(WRITE);
  const result = await confirm(token);
  expect(result.result.content[0].text).toMatch(/worlds.delete/);
  expect(commits).toBe(0);
});

it("does not finish a stranded delete without the scope", async () => {
  gone = true;
  const { plan } = await as(WRITE);
  await expect(plan({ kind: "drop", worldId })).rejects.toThrow(
    /worlds.delete/,
  );
  expect(await stateOf()).toEqual({ state: "active" });
});

it("lets worlds.write replace a fact but not only delete one", async () => {
  await setScope(WRITE);
  const args = { worldId, ...quad, previousObject: "old" };
  delta = { added: ["new"], removed: ["old"] };
  expect((await prepare("wazoo_update_quad", args)).token).toBeDefined();
  delta = { added: [], removed: ["old"] };
  const result = await call("wazoo_update_quad", args);
  expect(result.result.isError).toBe(true);
  expect(result.result.content[0].text).toMatch(/only delete/);
});

it("still deletes over REST with worlds.write", async () => {
  await setScope(WRITE);
  const res = await api(
    `/v1/worlds/${worldId}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${h.sessionToken}` },
    },
    h.env,
  );
  expect(res.status).toBe(200);
  expect(await stateOf()).toEqual({ state: "deleted" });
});
