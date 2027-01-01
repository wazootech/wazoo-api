import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  state,
  stripeUrl,
  useCheckoutHarness,
} from "./helpers/checkout-harness";

const PLAN = "/v1/users/me/plan";
const CHECKOUT = "/v1/users/me/billing/checkout";
const PORTAL = "/v1/users/me/billing/portal";

describe("while PRO_CHECKOUT_ENABLED is not true", () => {
  const h = useCheckoutHarness();
  const off = () => ({
    ...h.env,
    PRO_CHECKOUT_ENABLED: "false" as string | undefined,
  });
  const read = async (path: string, method: string, env = off()) => {
    const res = await h.asUser(path, method, env);
    return { status: res.status, body: await res.json() };
  };

  it("offers no checkout to a free user, and starts none", async () => {
    for (const value of ["false", "", "1", undefined]) {
      const env = { ...off(), PRO_CHECKOUT_ENABLED: value };
      const plan = await read(PLAN, "GET", env);
      expect(plan.body, String(value)).toMatchObject({
        plan: "free",
        billing: { checkoutAvailable: false, portalAvailable: false },
      });
      expect(await read(CHECKOUT, "POST", env), String(value)).toEqual({
        status: 503,
        body: {
          error: {
            code: "BILLING_NOT_CONFIGURED",
            message: "Paid plans are not available yet.",
          },
        },
      });
    }
    expect(state.stripeCalls).toHaveLength(0);
  });

  describe("for someone who already pays", () => {
    beforeEach(() =>
      h.run(
        "UPDATE users SET plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1' WHERE uid = ?",
        h.userUid,
      ),
    );

    it("still shows Pro and opens the billing portal", async () => {
      expect((await read(PLAN, "GET")).body).toMatchObject({
        plan: "pro",
        billing: { checkoutAvailable: false, portalAvailable: true },
      });
      expect(await read(PORTAL, "POST")).toEqual({
        status: 200,
        body: { url: stripeUrl },
      });
      expect(state.stripeCalls[0]?.path).toBe("/v1/billing_portal/sessions");
    });

    it("says they are on Pro, not that paid plans don't exist", async () => {
      expect(await read(CHECKOUT, "POST")).toMatchObject({
        status: 409,
        body: { error: { code: "ALREADY_SUBSCRIBED" } },
      });
    });
  });

  it("is set in wrangler.toml, as a text and not a boolean", () => {
    expect(readFileSync("wrangler.toml", "utf8")).toMatch(
      /^PRO_CHECKOUT_ENABLED = "(true|false)"$/m,
    );
  });
});
