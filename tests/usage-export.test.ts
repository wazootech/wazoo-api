import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportRoute } from "../src/routes/users/export-route";
import {
  FAILURES,
  usageReply,
  useUsageHarness,
  WORLD_ID,
} from "./helpers/usage-harness";

const PATH = "/v1/users/me/export";
const ExportSchema =
  exportRoute.responses[200].content["application/json"].schema;

describe("the account export has the daily counts (worlds-api#17)", () => {
  const h = useUsageHarness();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-05T01:00Z") });
    h.run("DELETE FROM usage_events");
    h.run(
      `INSERT INTO usage_events (uid, user_uid, world_id, metric, quantity, unit, create_time)
       SELECT 'u_1', user_uid, world_id, 'EMBEDDING_TOKENS', 77, 'token', '2026-12-01T10:00:00.000Z' FROM worlds WHERE world_id = ?`,
      WORLD_ID,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const recorded = {
    metric: "EMBEDDING_TOKENS",
    quantity: 77,
    unit: "token",
    createTime: "2026-12-01T10:00:00.000Z",
  };
  const counted = (day: string, metric: string, quantity: number) => ({
    metric,
    quantity,
    unit: "count",
    createTime: `${day}T00:00:00.000Z`,
  });

  it("adds one entry per day and count after the recorded events", async () => {
    h.answer(async () =>
      Response.json(
        usageReply([
          {
            day: "2026-12-02",
            requests: 7,
            sparqlRuns: 2,
            quadsImported: 500,
            quadsExported: 3,
          },
          {
            day: "2026-12-03",
            requests: 5,
            sparqlRuns: 0,
            quadsImported: 0,
            quadsExported: 0,
          },
        ]),
      ),
    );
    const res = await h.get(PATH);
    expect(res.status).toBe(200);
    const body = ExportSchema.strict().parse(await res.json());
    expect(body.worlds.map((world) => world.id)).toEqual([WORLD_ID]);
    expect(body.usageEvents).toEqual([
      recorded,
      counted("2026-12-02", "REQUESTS", 7),
      counted("2026-12-02", "SPARQL_RUNS", 2),
      counted("2026-12-02", "QUADS_IMPORTED", 500),
      counted("2026-12-02", "QUADS_EXPORTED", 3),
      counted("2026-12-03", "REQUESTS", 5),
    ]);
  });

  it("asks once, for all days that are kept, of this user only", async () => {
    h.answer(async () => Response.json(usageReply([])));
    const res = await h.get(PATH);
    const { user, usageEvents } = ExportSchema.parse(await res.json());
    expect(usageEvents).toEqual([recorded]);
    const calls = h.upstream().filter(({ url }) => url.includes("/usage"));
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET http://localhost:9999/admin/namespaces/${user.uid}/usage?from=2025-11-01&to=2026-12-05`,
    ]);
  });

  it("has every account field that is kept, and null where there is none", async () => {
    h.answer(async () => Response.json(usageReply([])));
    const exported = async () => {
      const res = await h.get(PATH);
      expect(res.status).toBe(200);
      const { user } = (await res.json()) as { user: Record<string, unknown> };
      const schema = ExportSchema.shape.user.strict();
      return schema.parse(user);
    };

    const free = await exported();
    expect(free).toMatchObject({
      country: "US",
      ageConfirmedAt: expect.stringMatching(/^\d{4}-/),
      plan: "free",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    const billing = (
      plan: string,
      customer: string,
      sub: string,
      uid: string,
    ) =>
      h.run(
        "UPDATE users SET plan = ?, stripe_customer_id = NULLIF(?, ''), stripe_subscription_id = NULLIF(?, '') WHERE uid = ?",
        plan,
        customer,
        sub,
        uid,
      );
    billing("pro", "cus_theirs", "sub_theirs", "other");
    billing("pro", "cus_mine", "sub_mine", free.uid);
    try {
      expect(await exported()).toEqual({
        ...free,
        plan: "pro",
        stripeCustomerId: "cus_mine",
        stripeSubscriptionId: "sub_mine",
      });
    } finally {
      billing("free", "", "", "other");
      billing("free", "", "", free.uid);
    }
  });

  it("refuses an admin token without asking", async () => {
    const res = await h.get(PATH, h.adminToken);
    expect(res.status).toBe(401);
    expect(h.upstream()).toEqual([]);
  });

  it.each(FAILURES)("answers 502 after %s", async (_name, reply) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.answer(reply);
    await h.expectUnavailable(await h.get(PATH));
  });
});
