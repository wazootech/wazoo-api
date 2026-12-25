import { describe, expect, it } from "vitest";
import app from "../src/index";
import type { Bindings } from "../src/env";

// An unset Stripe signing secret must not degrade into an unauthenticated
// endpoint (wazoo-api#76).

const executionCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

const WEBHOOK_SECRET = "whsec_test_signing_secret";

function bindings(overrides: Partial<Bindings> = {}): Bindings {
  return {
    WORLDS_API_URL: "http://localhost:9999",
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_ENV: "test",
    ...overrides,
  } as Bindings;
}

function post(path: string, body: string, env: Bindings, signature?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (signature !== undefined) headers["stripe-signature"] = signature;
  return Promise.resolve(
    app.request(path, { method: "POST", headers, body }, env, executionCtx),
  );
}

async function signStripeHeader(
  payload: string,
  secret: string,
): Promise<string> {
  // verifyStripeSignature computes HMAC-SHA256 over `${timestamp}.${body}`.
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  const hex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestamp},v1=${hex}`;
}

describe("stripe webhook fails closed (#76)", () => {
  it("rejects with 503 when STRIPE_WEBHOOK_SECRET is not configured", async () => {
    const res = await post("/v1/stripe/webhook", "{}", bindings());

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "SERVICE_UNAVAILABLE" },
    });
  });

  it("rejects an unsigned body with 503 when unconfigured, not 200", async () => {
    // This is the exact shape that returned 200 {"received":true} in
    // production before the fix.
    const res = await post(
      "/v1/stripe/webhook",
      JSON.stringify({
        id: "evt_probe",
        type: "customer.subscription.deleted",
        data: { object: { id: "sub_probe" } },
      }),
      bindings(),
    );

    expect(res.status).toBe(503);
  });

  it("still rejects a forged signature with 401 once configured", async () => {
    const res = await post(
      "/v1/stripe/webhook",
      "{}",
      bindings({ STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET }),
      "t=1,v1=deadbeef",
    );

    expect(res.status).toBe(401);
  });

  it("rejects a missing signature header with 401 once configured", async () => {
    const res = await post(
      "/v1/stripe/webhook",
      "{}",
      bindings({ STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET }),
    );

    expect(res.status).toBe(401);
  });

  it("accepts a correctly signed body when configured", async () => {
    const payload = JSON.stringify({ id: "evt_ok", type: "ping" });
    const signature = await signStripeHeader(payload, WEBHOOK_SECRET);

    const res = await post(
      "/v1/stripe/webhook",
      payload,
      bindings({ STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET }),
      signature,
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      received: true,
      handled: false,
    });
  });

  it("treats an empty-string secret as unconfigured, not as a valid one", async () => {
    // wrangler.toml ships STRIPE_PRICE_ID = ""; a blank secret must not be
    // read as "configured but matching nothing".
    const res = await post(
      "/v1/stripe/webhook",
      "{}",
      bindings({
        STRIPE_WEBHOOK_SECRET: "",
      }),
    );

    expect(res.status).toBe(503);
  });
});
