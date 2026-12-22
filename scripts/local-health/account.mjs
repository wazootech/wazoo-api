import { redact } from "../lib/redact.mjs";
import { assertOk, authHeaders, BASE_URL, test, testEmail } from "./harness.mjs";

/** Provisions the test user and lists its worlds. */
export async function checkUser() {
  await test("GET /v1/users/me?email=... creates/returns user", async () => {
    const res = await fetch(
      `${BASE_URL}/v1/users/me?email=${encodeURIComponent(testEmail)}&ageConfirmed=true&country=US`,
      { headers: authHeaders() },
    );
    const body = await res.json();
    if (res.status !== 200 && res.status !== 201) {
      throw new Error(`Unexpected status ${res.status}: ${JSON.stringify(body)}`);
    }
    if (!body.user?.uid) throw new Error("Missing user.uid");
    if (body.user.email !== testEmail)
      throw new Error(`Email mismatch: ${body.user.email}`);
    console.log(`        user uid: ${redact(body.user.uid)}`);
  });

  await test("GET /v1/worlds returns list (may be empty)", async () => {
    const res = await fetch(
      `${BASE_URL}/v1/worlds?email=${encodeURIComponent(testEmail)}`,
      { headers: authHeaders() },
    );
    await assertOk(res);
    const body = await res.json();
    if (!Array.isArray(body.worlds)) throw new Error("worlds is not an array");
  });
}

/** Lists platform tokens and validates the admin token. */
export async function checkTokens() {
  await test("GET /v1/auth/api-tokens lists platform tokens", async () => {
    const res = await fetch(`${BASE_URL}/v1/auth/api-tokens`, {
      headers: authHeaders(),
    });
    await assertOk(res);
    const body = await res.json();
    if (!Array.isArray(body.tokens)) throw new Error("tokens is not an array");
  });

  await test("GET /v1/auth/api-tokens/validate returns token expiry", async () => {
    const res = await fetch(`${BASE_URL}/v1/auth/api-tokens/validate`, {
      headers: authHeaders(),
    });
    await assertOk(res);
    const body = await res.json();
    if (typeof body.exp !== "number")
      throw new Error(`exp is not a number: ${typeof body.exp}`);
  });
}
