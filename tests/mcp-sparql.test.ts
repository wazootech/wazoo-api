import { expect, it } from "vitest";
import { api, useWorldsHarness } from "./helpers/worlds-harness";

const h = useWorldsHarness();

it("gives agents the query rules that keep results right", async () => {
  const response = await api(
    "/mcp",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${h.sessionToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    },
    h.env,
  );
  const body = await response.text();
  const json = body.match(/^data: (.*)$/m)?.[1] ?? body;
  const { result } = JSON.parse(json) as {
    result: { tools: { name: string; description: string }[] };
  };
  const text = result.tools.find(
    ({ name }) => name === "wazoo_sparql_query",
  )?.description;

  // Without BIND, a UNION of known subjects loses which row is whose.
  expect(text).toContain("BIND(<item> AS ?s)");
  // MINUS without a shared variable removes nothing.
  expect(text).toContain("use MINUS with a shared variable");
  // worlds-api cuts longer results without saying so.
  expect(text).toContain("At most 1,000 rows come back");
  // Some MCP clients cut a description at 2,048 characters.
  expect(text?.length).toBeLessThan(2048);
});
