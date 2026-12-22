import { expect, it } from "vitest";
import { privateBetaQuota } from "../src/lib/quota";
import { useMcpTools } from "./helpers/mcp-tools";
import { requestFromCall, state } from "./helpers/worlds-harness";

const { h, prepare, confirm, call } = useMcpTools();

it("returns the created world and a warning if its description fails", async () => {
  await h.env.DB.prepare(
    "CREATE TRIGGER reject_description BEFORE INSERT ON mcp_world_descriptions BEGIN SELECT RAISE(ABORT,'failed'); END",
  ).run();
  const { token } = await prepare("wazoo_create_world", {
    name: "Research",
    description: "Private notes",
  });
  const result = await confirm(token);
  expect(result.result.isError).toBeFalsy();
  expect(JSON.parse(result.result.content[0].text)).toMatchObject({
    world: { id: state.lastCreatedWorldId },
    warning: expect.stringContaining("description"),
  });
  expect(
    await h.env.DB.prepare(
      "SELECT payload FROM mcp_changes WHERE applied_at IS NOT NULL",
    ).first(),
  ).toEqual({ payload: "{}" });
});

it("refuses a create preview at quota without issuing a token", async () => {
  const limit = privateBetaQuota.maxWorlds;
  privateBetaQuota.maxWorlds = 0;
  try {
    const result = await call("wazoo_create_world", { name: "Research" });
    expect(result.result.isError).toBe(true);
    expect(result.result.content[0].text).toMatch(/limit/);
    expect(
      await h.env.DB.prepare(
        "SELECT token_hash FROM mcp_changes WHERE used_at IS NULL",
      ).first(),
    ).toBeNull();
  } finally {
    privateBetaQuota.maxWorlds = limit;
  }
});

it.each([404, 200, 503])(
  "checks the world once after a lost delete reply (GET %i)",
  async (status) => {
    const created = await prepare("wazoo_create_world", { name: "Research" });
    expect((await confirm(created.token)).result.isError).toBeFalsy();
    const worldId = state.lastCreatedWorldId;
    const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
    let commits = 0,
      reads = 0;
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      if (req.url.endsWith("/mcp")) {
        if (((await req.json()) as { revision?: string }).revision) {
          commits++;
          throw new Error("lost reply");
        }
        return Response.json({
          revision: "v1",
          added: [],
          removed: [],
          violations: [],
        });
      }
      if (req.method === "GET" && req.url.endsWith("/worlds/" + worldId)) {
        reads++;
        return Response.json(
          status === 200
            ? { state: "active" }
            : { error: { code: "NOT_FOUND" } },
          { status },
        );
      }
      return normal(input, init);
    });
    const { token } = await prepare("wazoo_delete_world", { worldId });
    const result = await confirm(token);
    expect(Boolean(result.result.isError)).toBe(status !== 404);
    expect((await confirm(token)).result.isError).toBe(true);
    expect([commits, reads]).toEqual([1, 1]);
    expect(
      await h.env.DB.prepare("SELECT state FROM worlds WHERE world_id=?")
        .bind(worldId)
        .first(),
    ).toMatchObject({ state: status === 404 ? "deleted" : "active" });
  },
);
