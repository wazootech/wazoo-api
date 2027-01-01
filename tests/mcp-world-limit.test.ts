import { beforeEach, expect, it } from "vitest";
import { useMcpTools } from "./helpers/mcp-tools";
import { requestFromCall, state } from "./helpers/worlds-harness";

const { h, prepare, confirm, call } = useMcpTools();

const worlds = () =>
  h.env.DB.prepare("SELECT COUNT(*) AS n FROM worlds").first<{ n: number }>();

beforeEach(async () => {
  await h.env.DB.prepare("DELETE FROM worlds").run();
  await h.env.DB.prepare("DELETE FROM mcp_changes").run();
  // Every account counts as new.
  h.env.NEW_ACCOUNT_MAX_WORLDS = "1";
  h.env.WORLD_LIMIT_SINCE = "2000-01-01T00:00:00.000Z";
});

it("refuses a create preview at the limit without issuing a token", async () => {
  await confirm((await prepare("wazoo_create_world", { name: "One" })).token);
  const { result } = await call("wazoo_create_world", { name: "Two" });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toBe(
    "Your account can have 1 World. Delete it to make room for another.",
  );
  expect(
    await h.env.DB.prepare(
      "SELECT token_hash FROM mcp_changes WHERE used_at IS NULL",
    ).first(),
  ).toBeNull();
});

it("checks the limit again when a preview is confirmed", async () => {
  const one = await prepare("wazoo_create_world", { name: "One" });
  const two = await prepare("wazoo_create_world", { name: "Two" });
  expect((await confirm(one.token)).result.isError).toBeFalsy();
  const { result } = await confirm(two.token);
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("RESOURCE_EXHAUSTED");
  expect(await worlds()).toEqual({ n: 1 });
});

it("creates no world for a new account whose storage limit can't be set", async () => {
  const { token } = await prepare("wazoo_create_world", { name: "One" });
  const before = state.lastCreatedWorldId;
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  h.worldsApiMock.mockImplementation((input, init) =>
    requestFromCall(input, init).url.endsWith("/storage-limit")
      ? Promise.resolve(Response.json({}, { status: 500 }))
      : normal(input, init),
  );
  const { result } = await confirm(token);
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("Your World was not created");
  expect(state.lastCreatedWorldId).toBe(before);
  expect(await worlds()).toEqual({ n: 0 });
});
