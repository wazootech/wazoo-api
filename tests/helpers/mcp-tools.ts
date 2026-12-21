import { expect } from "vitest";
import { api, useWorldsHarness } from "./worlds-harness";

/** useMcpTools drives the real MCP endpoint with a platform session. */
export function useMcpTools() {
  const h = useWorldsHarness();
  async function rpc(method: string, params: unknown = {}) {
    const res = await api(
      "/mcp",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      },
      h.env,
    );
    const raw = await res.text();
    expect(res.status, raw).toBe(200);
    return JSON.parse(
      raw.startsWith("{") ? raw : raw.split("data: ")[1].split("\n")[0],
    );
  }
  const call = (name: string, args: unknown) =>
    rpc("tools/call", { name, arguments: args });
  const confirm = (token: string) => call("wazoo_confirm", { token });
  async function prepare(name: string, args: unknown) {
    const result = await call(name, args);
    expect(result.result.isError, result.result.content[0].text).toBeFalsy();
    return JSON.parse(result.result.content[0].text);
  }
  return { h, rpc, call, prepare, confirm };
}
