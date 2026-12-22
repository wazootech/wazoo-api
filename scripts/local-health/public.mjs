import { redact } from "../lib/redact.mjs";
import {
  assertBadRequest,
  assertOk,
  assertUnauthorized,
  authHeaders,
  BASE_URL,
  test,
} from "./harness.mjs";

/** Liveness and the OpenAPI document. */
export async function checkPublic() {
  await test("GET /health returns ok", async () => {
    const res = await fetch(`${BASE_URL}/health`);
    await assertOk(res);
    const body = await res.json();
    if (body.status !== "ok") throw new Error(`status is ${body.status}`);
  });

  await test("GET /openapi.json returns OpenAPI spec", async () => {
    const res = await fetch(`${BASE_URL}/openapi.json`);
    await assertOk(res);
    const body = await res.json();
    if (!body.openapi) throw new Error("Missing openapi version");
    if (!body.paths) throw new Error("Missing paths");
    if (!body.info) throw new Error("Missing info");
    console.log(
      `        OpenAPI ${redact(body.openapi)}: ${Object.keys(body.paths).length} paths, ${redact(body.info.title)}`,
    );
  });
}

/** Requests that auth or schema validation must refuse. */
export async function checkRejections() {
  await test("GET /v1/worlds without token returns 401", async () => {
    const res = await fetch(`${BASE_URL}/v1/worlds`);
    await assertUnauthorized(res);
  });

  await test("GET /v1/worlds with invalid token returns 401", async () => {
    const res = await fetch(`${BASE_URL}/v1/worlds`, {
      headers: { Authorization: "Bearer wzp_invalidtoken123" },
    });
    await assertUnauthorized(res);
  });

  await test("POST /v1/worlds without body returns 400", async () => {
    const res = await fetch(`${BASE_URL}/v1/worlds`, {
      method: "POST",
      headers: authHeaders(),
    });
    await assertBadRequest(res);
  });

  await test("POST /v1/worlds rejects a client-supplied worldId", async () => {
    const res = await fetch(`${BASE_URL}/v1/worlds`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        worldId: "",
        displayName: "Test",
      }),
    });
    await assertBadRequest(res);
  });

  await test("POST /v1/users/me without email returns 400", async () => {
    const res = await fetch(`${BASE_URL}/v1/users/me`, {
      headers: authHeaders(),
    });
    await assertBadRequest(res);
  });
}
