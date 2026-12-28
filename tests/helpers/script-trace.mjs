// Preloaded with `node --import` to run an operational script through its live
// code path (no --dry-run) with only the global fetch replaced: requests go to
// the mock and are appended to SCRIPT_TRACE. SCRIPT_FAULTS is a JSON map of
// "METHOD host/path" to a status, or 0 for a network error; SCRIPT_FAULT_BODY
// replaces the body those faults return.
import { appendFileSync } from "node:fs";
import { createMockFetch } from "../../scripts/lib/mock.mjs";

Date.now = () => 1_800_000_000_000;
const mock = createMockFetch();
const faults = JSON.parse(process.env.SCRIPT_FAULTS ?? "{}");
const faultBody = process.env.SCRIPT_FAULT_BODY ?? '{"error":"injected"}';

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method ?? "GET";
  const headers = JSON.stringify([...new Headers(init.headers)]);
  const extras = [init.redirect, init.signal && "timeout"].filter(Boolean);
  appendFileSync(
    process.env.SCRIPT_TRACE,
    [method, url.href, headers, init.body, ...extras]
      .filter(Boolean)
      .join(" ") + "\n",
  );
  const fault = faults[`${method} ${url.host}${url.pathname}`];
  if (fault === 0) throw new TypeError("fetch failed");
  if (fault) return new Response(faultBody, { status: fault });
  return mock(input, init);
};
