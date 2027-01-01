import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Bindings } from "../src/env";

const env = { WAZOO_ENV: "test" } as unknown as Bindings;
const executionCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("POST /v1/auth/workos-session (retired path)", () => {
  it("falls through to normal API authentication without redirecting", async () => {
    const res = await app.request(
      "/v1/auth/workos-session",
      { method: "POST", body: JSON.stringify({ email: "a@b.test" }) },
      env,
      executionCtx,
    );
    expect(res.status).toBe(401);
    expect(res.headers.has("location")).toBe(false);
  });
});
