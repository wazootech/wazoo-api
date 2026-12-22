/** Target, credentials, counters and assertions for the local health checks. */
import { required } from "../lib/env.mjs";
import { redact, secret } from "../lib/redact.mjs";

export const BASE_URL = process.argv[2] ?? "http://localhost:8787";
try {
  const url = new URL(BASE_URL);
  if (
    !(
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    )
  ) {
    throw new Error(`BASE_URL must be http://localhost or http://127.0.0.1`);
  }
} catch (err) {
  throw new Error(
    `BASE_URL must be http://localhost or http://127.0.0.1`,
    { cause: err },
  );
}
export const ADMIN_TOKEN = secret(required("WAZOO_PLATFORM_ADMIN_TOKEN"));

export const testEmail = `health-${Date.now()}@wazoo.dev`;
export const counts = { passed: 0, failed: 0 };

export async function test(name, fn) {
  try {
    await fn();
    counts.passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    counts.failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${redact(err.message)}`);
  }
}

async function assertStatus(res, expected) {
  if (res.status !== expected) {
    // Redact before cutting, or a token cut short would no longer match.
    const body = redact(await res.text());
    throw new Error(
      `Expected ${expected}, got ${res.status}: ${body.slice(0, 200)}`,
    );
  }
}

export async function assertOk(res) {
  await assertStatus(res, 200);
}

export async function assertBadRequest(res) {
  await assertStatus(res, 400);
}

export async function assertUnauthorized(res) {
  await assertStatus(res, 401);
}

export async function assertNotFound(res) {
  await assertStatus(res, 404);
}

export function authHeaders() {
  return {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
    "Content-Type": "application/json",
  };
}
