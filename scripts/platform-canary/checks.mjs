const TIMEOUT_MS = 10_000;
const ATTEMPTS = 2;

async function get(url, init = {}) {
  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

async function json(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Returns `[name, run]` pairs; `run` resolves to a problem, or null if fine. */
export const createChecks = ({ API, WORLDS, CONSOLE }) => [
  ["api /health", async () => {
    const r = await get(`${API}/health`);
    const b = await json(r);
    return r.status === 200 && b?.status === "ok"
      ? null
      : `status ${r.status}, body.status ${String(b?.status)}`;
  }],
  ["api /ready", async () => {
    const r = await get(`${API}/ready`);
    const b = await json(r);
    return r.status === 200 && b?.status === "ready"
      ? null
      : `status ${r.status}, body.status ${String(b?.status)}`;
  }],
  ["api /openapi.json", async () => {
    const r = await get(`${API}/openapi.json`);
    const b = await json(r);
    return r.status === 200 && b?.openapi !== undefined && b?.paths !== undefined
      ? null
      : `status ${r.status}, not an OpenAPI document`;
  }],
  ["api rejects unauthenticated /v1/worlds", async () => {
    const r = await get(`${API}/v1/worlds`);
    return r.status === 401 ? null : `expected 401, got ${r.status}`;
  }],
  ["worlds /health", async () => {
    const r = await get(`${WORLDS}/health`);
    const b = await json(r);
    return r.status === 200 && b?.status === "ok"
      ? null
      : `status ${r.status}, body.status ${String(b?.status)}`;
  }],
  ["worlds /ready", async () => {
    const r = await get(`${WORLDS}/ready`);
    const b = await json(r);
    return r.status === 200 && b?.status === "ready"
      ? null
      : `status ${r.status}, body.status ${String(b?.status)}`;
  }],
  ["worlds /openapi.json", async () => {
    const r = await get(`${WORLDS}/openapi.json`);
    const b = await json(r);
    return r.status === 200 && b?.openapi !== undefined && b?.paths !== undefined
      ? null
      : `status ${r.status}, not an OpenAPI document`;
  }],
  ["worlds rejects unauthenticated /worlds", async () => {
    const r = await get(`${WORLDS}/worlds`);
    return r.status === 401 ? null : `expected 401, got ${r.status}`;
  }],
  ["console /api/health", async () => {
    const r = await get(`${CONSOLE}/api/health`);
    const b = await json(r);
    return r.status === 200 && b?.status === "ok"
      ? null
      : `status ${r.status}, body.status ${String(b?.status)}`;
  }],
  ["console redirects unauthenticated /worlds", async () => {
    const r = await get(`${CONSOLE}/worlds`, { redirect: "manual" });
    return r.status >= 300 && r.status < 400
      ? null
      : `expected 3xx, got ${r.status}`;
  }],
];
