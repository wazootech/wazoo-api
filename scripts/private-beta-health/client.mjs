/** Run settings, shared state and request plumbing for the beta health steps. */
import { normalizeBaseUrl, required } from "../lib/env.mjs";
import { redact, secret } from "../lib/redact.mjs";

const apiBaseUrl = normalizeBaseUrl(
  process.env.API_BASE_URL ?? "http://localhost:8787",
);
const worldsBaseUrl = normalizeBaseUrl(
  process.env.WORLDS_API_URL ?? "https://data.wazoo.dev",
);
const adminToken = secret(required("WAZOO_PLATFORM_ADMIN_TOKEN", fail));
export const runId = process.env.WAZOO_HEALTH_RUN_ID ?? Date.now().toString(36);
export const email = process.env.WAZOO_HEALTH_EMAIL ?? `health+${runId}@wazoo.dev`;
export const worldNames = [
  process.env.WAZOO_HEALTH_WORLD ?? `health-${runId}`,
  process.env.WAZOO_HEALTH_WORLD_2 ?? `health-${runId}-b`,
];

export const state = {
  userUid: null,
  worldId: null,
  worldByName: {},
  worldTokenUid: null,
  worldToken: null,
};

export async function apiRequest(path, options = {}) {
  return request(apiBaseUrl, path, {
    token: adminToken,
    ...options,
  });
}

export async function worldsRequest(path, options = {}) {
  return request(worldsBaseUrl, path, {
    token: state.worldToken,
    ...options,
  });
}

async function request(baseUrl, path, options = {}) {
  const headers = new Headers(options.headers);
  if (options.auth !== false) {
    if (!options.token) throw new Error(`Missing token for ${path}`);
    headers.set("authorization", `Bearer ${options.token}`);
  }
  if (options.body !== undefined)
    headers.set("content-type", "application/json");

  const response = await fetch(new URL(path.replace(/^\//, ""), baseUrl), {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const body = parseBody(text);
  const allowed = new Set(options.allowStatus ?? [200, 201, 204]);
  if (!allowed.has(response.status)) {
    throw new Error(
      redact(
        `${options.method ?? "GET"} ${path} failed with ${response.status}: ${text}`,
      ),
    );
  }
  return { status: response.status, body };
}

function parseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function fail(message) {
  console.error(`\nPrivate beta health test failed: ${redact(message)}`);
  process.exit(1);
}
