import { beforeEach, expect, it } from "vitest";
import { useMcpTools } from "./helpers/mcp-tools";
import { requestFromCall, state } from "./helpers/worlds-harness";

const { h, prepare, confirm, call } = useMcpTools();
beforeEach(async () => {
  await h.env.DB.prepare("DELETE FROM mcp_changes").run();
});
const stateOf = (worldId: string) =>
  h.env.DB.prepare("SELECT state FROM worlds WHERE world_id=?")
    .bind(worldId)
    .first();

it.each([
  ["a list call", () => call("wazoo_list_worlds", {})],
  ["any confirmation", () => confirm("x".repeat(72))],
])("purges expired previews on %s and keeps live ones", async (_, act) => {
  const old = await prepare("wazoo_create_world", {
    name: "Old",
    description: "Private notes",
  });
  await h.env.DB.prepare(
    "UPDATE mcp_changes SET expires_at=0 WHERE used_at IS NULL",
  ).run();
  // Insert directly: preparing another change would purge the expired row.
  await h.env.DB.prepare(
    "INSERT INTO mcp_changes(token_hash,user_uid,client_uid,payload,expires_at) SELECT 'live',user_uid,client_uid,'{}',? FROM mcp_changes WHERE expires_at=0",
  )
    .bind(Date.now() + 60000)
    .run();
  await act();
  const rows = await h.env.DB.prepare(
    "SELECT token_hash FROM mcp_changes WHERE used_at IS NULL",
  ).all();
  expect(rows.results).toEqual([{ token_hash: "live" }]);
  expect((await confirm(old.token)).result.content[0].text).toMatch(/expired/i);
});

const notFound = { error: { code: "NOT_FOUND", message: "World not found" } };

/** strand creates a world whose data-plane copy answers GET as given. */
async function strand(read: () => Response) {
  const created = await prepare("wazoo_create_world", { name: "Research" });
  expect((await confirm(created.token)).result.isError).toBeFalsy();
  const worldId = state.lastCreatedWorldId;
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  let reads = 0;
  h.worldsApiMock.mockImplementation(async (input, init) => {
    const req = requestFromCall(input, init);
    if (req.url.endsWith("/mcp"))
      return Response.json(notFound, { status: 404 });
    if (req.method === "GET" && req.url.endsWith("/worlds/" + worldId)) {
      reads++;
      return read();
    }
    return normal(input, init);
  });
  return { worldId, reads: () => reads };
}

const unused = () =>
  h.env.DB.prepare("SELECT 1 FROM mcp_changes WHERE used_at IS NULL").first();

it("finishes a stranded delete at preview without issuing a token", async () => {
  const { worldId } = await strand(() =>
    Response.json(notFound, { status: 404 }),
  );
  const result = await prepare("wazoo_delete_world", { worldId });
  expect(result).toMatchObject({ worldId, reconciled: true });
  expect(result.message).toMatch(/already deleted/);
  expect(result.token).toBeUndefined();
  expect(await unused()).toBeNull();
  expect(result.expireAt).toBeUndefined();
  expect(
    await h.env.DB.prepare(
      "SELECT state,delete_time,expire_time FROM worlds WHERE world_id=?",
    )
      .bind(worldId)
      .first(),
  ).toEqual({ state: "deleted", delete_time: null, expire_time: null });
});

it("takes the dates of a stranded delete from worlds-api", async () => {
  const { worldId } = await strand(() =>
    Response.json(notFound, { status: 404 }),
  );
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  const dates = {
    deleteTime: "2026-12-01T00:00:00.000Z",
    expireTime: "2026-12-31T00:00:00.000Z",
  };
  h.worldsApiMock.mockImplementation(async (input, init) =>
    requestFromCall(input, init).url.includes("/deleted-worlds")
      ? Response.json({ worlds: [{ id: worldId, ...dates }] })
      : normal(input, init),
  );
  await prepare("wazoo_delete_world", { worldId });
  expect(
    await h.env.DB.prepare(
      "SELECT state,purge_status,delete_time,expire_time FROM worlds WHERE world_id=?",
    )
      .bind(worldId)
      .first(),
  ).toEqual({
    state: "deleted",
    purge_status: "erase_name",
    delete_time: dates.deleteTime,
    expire_time: dates.expireTime,
  });
});

it.each([
  ["a 5xx", () => Response.json(notFound, { status: 503 })],
  ["an auth error", () => Response.json(notFound, { status: 401 })],
  ["an uncoded 404", () => new Response("missing", { status: 404 })],
  ["an existing world", () => Response.json({ state: "active" })],
  [
    "a timeout",
    () => {
      throw new Error("timeout");
    },
  ],
])("leaves the world active after %s", async (_, read) => {
  const { worldId, reads } = await strand(read);
  const result = await call("wazoo_delete_world", { worldId });
  expect(result.result.isError).toBe(true);
  expect(reads()).toBe(1);
  expect(await unused()).toBeNull();
  expect(await stateOf(worldId)).toEqual({ state: "active" });
});

it("never reconciles another user's world or a quad preview", async () => {
  const { worldId, reads } = await strand(() =>
    Response.json(notFound, { status: 404 }),
  );
  const quad = { worldId, subject: "urn:a", predicate: "urn:b", object: "c" };
  expect((await call("wazoo_delete_quad", quad)).result.isError).toBe(true);
  await h.env.DB.prepare(
    "INSERT INTO users(uid,email) VALUES('other','other@example.com')",
  ).run();
  await h.env.DB.prepare("UPDATE worlds SET user_uid='other' WHERE world_id=?")
    .bind(worldId)
    .run();
  const result = await call("wazoo_delete_world", { worldId });
  expect(result.result.content[0].text).toContain("World not found");
  expect(reads()).toBe(0);
  expect(await stateOf(worldId)).toEqual({ state: "active" });
});
