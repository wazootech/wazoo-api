import { beforeEach, describe, expect, it } from "vitest";
import { useUsageHarness, WORLD_ID } from "./helpers/usage-harness";
import { api, TEST_EMAIL } from "./helpers/worlds-harness";

describe("recording a world's usage", () => {
  const h = useUsageHarness();

  const record = (quantity: number) =>
    api(
      `/v1/worlds/${WORLD_ID}/usage`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ user: TEST_EMAIL, metric: "ROWS", quantity }),
      },
      h.env,
    );
  const recorded = () => h.run("SELECT metric, quantity FROM usage_events");

  beforeEach(() => {
    h.run("DELETE FROM usage_events");
    h.run("DELETE FROM world_limits");
    h.run(
      "INSERT INTO world_limits (world_id, metric, limit_quantity) VALUES (?, 'ROWS', 10)",
      WORLD_ID,
    );
  });

  it("records up to the limit that the owner can read, and no more", async () => {
    const limits = await h.get(`/v1/worlds/${WORLD_ID}/limits`);
    expect(await limits.json()).toEqual({
      limits: [{ metric: "ROWS", limitQuantity: 10 }],
    });
    expect((await record(10)).status).toBe(201);
    const over = await record(1);
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({
      error: { code: "RESOURCE_EXHAUSTED" },
      quota: { state: "THROTTLED", reason: "ROWS_EXCEEDED" },
    });
    expect(recorded()).toEqual([{ metric: "ROWS", quantity: 10 }]);
  });
});
