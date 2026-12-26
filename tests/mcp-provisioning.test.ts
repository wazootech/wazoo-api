import { expect, it } from "vitest";
import { useMcpTools } from "./helpers/mcp-tools";
import { requestFromCall, state } from "./helpers/worlds-harness";

const { h, prepare, confirm } = useMcpTools();

it("rolls back a failed MCP schema import and consumes its confirmation", async () => {
  const normal = h.worldsApiMock.getMockImplementation() as typeof fetch;
  const deleted: string[] = [];
  h.worldsApiMock.mockImplementation(async (input, init) => {
    const req = requestFromCall(input, init);
    if (req.url.endsWith("/import"))
      return Response.json(
        { error: { code: "INVALID_ARGUMENT", message: "Invalid shape" } },
        { status: 400 },
      );
    if (req.method === "DELETE") {
      deleted.push(new URL(req.url).pathname);
      return new Response(null, { status: 204 });
    }
    return normal(input, init);
  });
  const { token } = await prepare("wazoo_create_world", {
    name: "Invalid",
    schema: [{ subject: "urn:s", predicate: "urn:p", object: "bad" }],
  });
  const result = await confirm(token);
  expect(result.result.isError).toBe(true);
  expect(result.result.content[0].text).toContain("Schema import failed");
  expect(deleted).toEqual([
    "/worlds/" + state.lastCreatedWorldId,
    "/api-keys/key-1",
  ]);
  expect(
    await h.env.DB.prepare("SELECT world_id FROM worlds").first(),
  ).toBeNull();
  expect((await confirm(token)).result.content[0].text).toMatch(
    /already used/i,
  );
});
