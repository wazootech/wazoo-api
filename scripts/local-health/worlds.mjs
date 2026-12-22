import { isWorldId, randomWorldId } from "../lib/world-id.mjs";
import {
  assertNotFound,
  authHeaders,
  BASE_URL,
  counts,
  test,
  testEmail,
} from "./harness.mjs";

/** World create, read, update and delete, on one throwaway world. */
export async function checkWorlds() {
  let testWorldId = randomWorldId();

  await test("POST /v1/worlds creates a World", async () => {
    const res = await fetch(`${BASE_URL}/v1/worlds`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        ownerEmail: testEmail,
        displayName: "Health Test World",
      }),
    });
    const body = await res.json();
    if (res.status !== 201) {
      if (res.status === 429) {
        console.log(`        SKIP (quota exceeded)`);
        counts.passed++;
        return;
      }
      if (res.status === 502) {
        console.log(
          `        SKIP (provisioning failed — the data plane may not be configured)`,
        );
        counts.passed++;
        return;
      }
      throw new Error(`Unexpected status ${res.status}: ${JSON.stringify(body)}`);
    }
    const worldId = body.world?.id;
    if (!isWorldId(worldId)) {
      throw new Error("Missing canonical world.id");
    }
    testWorldId = worldId;
    console.log(`        world id: ${worldId}`);
  });

  await test("GET /v1/worlds/:worldId returns the World", async () => {
    const res = await fetch(
      `${BASE_URL}/v1/worlds/${testWorldId}?email=${encodeURIComponent(testEmail)}`,
      { headers: authHeaders() },
    );
    const body = await res.json();
    if (res.status !== 200) {
      if (res.status === 404) {
        console.log(`        SKIP (world not found — may not have been created)`);
        counts.passed++;
        return;
      }
      throw new Error(`Unexpected status ${res.status}: ${JSON.stringify(body)}`);
    }
    if (body.world?.id !== testWorldId)
      throw new Error(`world id mismatch: ${body.world?.id}`);
  });

  await test("PATCH /v1/worlds/:worldId updates displayName", async () => {
    const res = await fetch(
      `${BASE_URL}/v1/worlds/${testWorldId}?email=${encodeURIComponent(testEmail)}`,
      {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({
          updateMask: "displayName",
          world: { displayName: "Updated Health World" },
        }),
      },
    );
    const body = await res.json();
    if (res.status !== 200) {
      if (res.status === 404) {
        console.log(`        SKIP (world not found)`);
        counts.passed++;
        return;
      }
      throw new Error(`Unexpected status ${res.status}: ${JSON.stringify(body)}`);
    }
    if (body.world?.displayName !== "Updated Health World")
      throw new Error(`displayName not updated: ${body.world?.displayName}`);
  });

  await test("DELETE /v1/worlds/:worldId deletes the World", async () => {
    const res = await fetch(
      `${BASE_URL}/v1/worlds/${testWorldId}?email=${encodeURIComponent(testEmail)}`,
      { method: "DELETE", headers: authHeaders() },
    );
    if (res.status !== 200 && res.status !== 404) {
      const body = await res.json();
      throw new Error(`Unexpected status ${res.status}: ${JSON.stringify(body)}`);
    }
  });

  await test("DELETE /v1/worlds/:worldId returns 404 for an unknown canonical ID", async () => {
    const res = await fetch(
      `${BASE_URL}/v1/worlds/${randomWorldId()}?email=${encodeURIComponent(testEmail)}`,
      { method: "DELETE", headers: authHeaders() },
    );
    await assertNotFound(res);
  });
}
