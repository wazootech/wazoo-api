// Loads both exports of the installed package and sends a real request through
// it to a local server. It fails if the request or the parsed result is wrong,
// and prints what it saw as one line of JSON. check-package.ts runs this same
// file on Node.js, Bun and Deno and compares the lines, so it uses only syntax
// and globals that all three have.
//
// Usage: <runtime> package-probe.mjs <package specifier>
import { deepStrictEqual } from "node:assert/strict";
import { createServer } from "node:http";
import process from "node:process";

const base = process.argv[2];
const api = await import(base);
const { default: spec } = await import(`${base}/openapi.json`, {
  with: { type: "json" },
});

const requests = [];
const reply = { worlds: [{ id: "w_test", displayName: "Test" }] };
const server = createServer((request, response) => {
  const { method, url, headers } = request;
  requests.push({ method, url, authorization: headers.authorization });
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(reply));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const config = {
  baseUrl: `http://127.0.0.1:${server.address().port}`,
  auth: "secret-token",
};

// Try the shared client and a client passed to the call. Deno once rejected the
// second one, because it reads `client` in a RequestInit as a Deno.HttpClient.
api.client.setConfig(config);
for (const option of [{}, { client: api.createClient(config) }]) {
  const { data, error } = await api.listWorlds({
    ...option,
    query: { email: "user@example.com" },
  });
  deepStrictEqual({ data, error }, { data: reply, error: undefined });
  deepStrictEqual(requests.pop(), {
    method: "GET",
    url: "/v1/worlds?email=user%40example.com",
    authorization: "Bearer secret-token",
  });
}
server.closeAllConnections();
server.close();

console.log(
  JSON.stringify({
    exports: Object.keys(api).sort(),
    openapi: [spec.info.title, Object.keys(spec.paths).length],
  }),
);
