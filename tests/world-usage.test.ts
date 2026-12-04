import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageSummarySchema } from "../src/lib/schemas";
import {
  FAILURES,
  FOREIGN_WORLD_ID,
  type Day,
  usageReply,
  useUsageHarness,
  WORLD_ID,
} from "./helpers/usage-harness";

const PATH = `/v1/worlds/${WORLD_ID}/usage`;
const DAYS: Day[] = [
  {
    day: "2026-12-02",
    requests: 7,
    sparqlRuns: 2,
    quadsImported: 500,
    quadsExported: 0,
  },
  {
    day: "2026-12-03",
    requests: 5,
    sparqlRuns: 1,
    quadsImported: 20,
    quadsExported: 0,
  },
];
const COUNTED = [
  { metric: "QUADS_EXPORTED", quantity: 0 },
  { metric: "QUADS_IMPORTED", quantity: 520 },
  { metric: "REQUESTS", quantity: 12 },
  { metric: "SPARQL_RUNS", quantity: 3 },
];
const OLDEST = "2025-11-01";

describe("world usage comes from worlds-api (worlds-api#17)", () => {
  const h = useUsageHarness();

  async function read(query = "") {
    const res = await h.get(`${PATH}${query}`);
    expect(res.status).toBe(200);
    return UsageSummarySchema.strict().parse(await res.json());
  }

  function record(metric: string, quantity: number, time: string) {
    h.run(
      `INSERT INTO usage_events (uid, user_uid, world_id, metric, quantity, unit, create_time)
       SELECT lower(hex(randomblob(8))), user_uid, world_id, ?, ${quantity}, 'count', ? FROM worlds WHERE world_id = ?`,
      metric,
      time,
      WORLD_ID,
    );
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-05T01:00Z") });
    h.run("DELETE FROM usage_events");
    h.run("DELETE FROM world_limits");
    h.answer(async () => Response.json(usageReply(DAYS)));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("adds the four counts to the recorded totals, and no events", async () => {
    record("EMBEDDING_TOKENS", 77, "2026-12-01T00:00:00.000Z");
    record("health.requests", 1, "2026-12-01T00:00:00.000Z");
    const { usage, quota } = await read();
    expect(usage.world).toBe(`worlds/${WORLD_ID}`);
    expect(usage.total).toEqual([
      { metric: "EMBEDDING_TOKENS", quantity: 77 },
      ...COUNTED,
      { metric: "health.requests", quantity: 1 },
    ]);
    expect(usage.events.map((event) => event.metric).sort()).toEqual([
      "EMBEDDING_TOKENS",
      "health.requests",
    ]);
    expect(quota).toEqual({ state: "OK", usagePercent: 0, limits: [] });
  });

  it("has none of the four when no day has usage", async () => {
    h.answer(async () => Response.json(usageReply([])));
    expect((await read()).usage.total).toEqual([]);
    record("EMBEDDING_TOKENS", 77, "2026-12-01T00:00:00.000Z");
    expect((await read()).usage.total).toEqual([
      { metric: "EMBEDDING_TOKENS", quantity: 77 },
    ]);
  });

  it("leaves recorded rows with the name of a count out of the totals", async () => {
    record("REQUESTS", 1_000_000, "2026-12-01T00:00:00.000Z");
    const { usage } = await read();
    expect(usage.total).toEqual(COUNTED);
    expect(usage.events).toHaveLength(1);
  });

  it("asks for this world only, with the admin key", async () => {
    await read("?from=2026-11-05");
    const [request, ...more] = h.upstream();
    expect(more).toEqual([]);
    expect(request.method).toBe("GET");
    expect(request.url).toBe(
      `http://localhost:9999/worlds/${WORLD_ID}/usage?from=2026-11-05&to=2026-12-05`,
    );
    expect(request.headers.get("authorization")).toBe("Bearer test");
  });

  it("answers for somebody else's world as before, without asking", async () => {
    const unknown = "w_00000000000000000000000099";
    for (const id of [FOREIGN_WORLD_ID, unknown]) {
      for (const query of ["", "?from=garbage", "?email=other@example.com"]) {
        const res = await h.get(`/v1/worlds/${id}/usage${query}`);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          error: { code: "NOT_FOUND", message: "World not found" },
        });
      }
    }
    const anonymous = await h.get(PATH, "wzp_wrong");
    expect(anonymous.status).toBe(401);
    expect(h.upstream()).toEqual([]);
  });

  it("lets a platform admin read a user's world by email", async () => {
    const path = `/v1/worlds/${FOREIGN_WORLD_ID}/usage?email=other@example.com`;
    const res = await h.get(path, h.adminToken);
    expect(res.status).toBe(200);
    expect(h.upstream()[0].url).toContain(`/worlds/${FOREIGN_WORLD_ID}/usage?`);
  });

  it.each(FAILURES)("answers 502 after %s", async (_name, reply) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.answer(reply);
    record("EMBEDDING_TOKENS", 77, "2026-12-01T00:00:00.000Z");
    await h.expectUnavailable(await h.get(PATH));
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("upstream-detail");
  });

  it("answers 502 when worlds-api takes over 5 seconds", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => timeout(20));
    h.answer(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    await h.expectUnavailable(await h.get(PATH));
    expect(spy).toHaveBeenCalledExactlyOnceWith(5000);
  });

  it("answers 502 when worlds-api isn't configured", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = h.env as { WORLDS_API_URL?: string };
    const url = env.WORLDS_API_URL;
    delete env.WORLDS_API_URL;
    try {
      await h.expectUnavailable(await h.get(PATH));
    } finally {
      env.WORLDS_API_URL = url;
    }
  });

  it("compares limits with all recorded usage, whatever the range", async () => {
    h.run(
      "INSERT INTO world_limits (world_id, metric, limit_quantity) SELECT ?, 'SPARQL_QUERIES', 1000",
      WORLD_ID,
    );
    record("SPARQL_QUERIES", 900, "2026-01-01T00:00:00.000Z");
    record("SPARQL_QUERIES", 50, "2026-12-04T00:00:00.000Z");
    const quota = {
      state: "WARN",
      usagePercent: 95,
      limits: [
        {
          metric: "SPARQL_QUERIES",
          quantity: 950,
          limitQuantity: 1000,
          usagePercent: 95,
        },
      ],
    };
    const all = await read();
    const recent = await read("?from=2026-11-06");
    const future = await read("?from=2027-01-01");
    expect(all.quota).toEqual(quota);
    expect(recent.quota).toEqual(quota);
    expect(future.quota).toEqual(quota);

    const recorded = (summary: typeof all) =>
      summary.usage.total.find(({ metric }) => metric === "SPARQL_QUERIES");
    expect(recorded(all)?.quantity).toBe(950);
    expect(recorded(recent)?.quantity).toBe(50);
    expect(recorded(future)).toBeUndefined();
  });

  it.each([
    ["", OLDEST, "2026-12-05"],
    ["?from=&to=", OLDEST, "2026-12-05"],
    ["?from=2026-11-05", "2026-11-05", "2026-12-05"],
    ["?from=2026-11-05&to=2026-11-05", "2026-11-05", "2026-11-05"],
    ["?from=2026-11-05T23:59:59.999Z", "2026-11-05", "2026-12-05"],
    ["?from=2026-11-05T23:59:59", "2026-11-05", "2026-12-05"],
    ["?from=2026-11-05T23:30:00-05:00", "2026-11-06", "2026-12-05"],
    ["?from=2026-11-05T00:30:00%2B02:00", "2026-11-04", "2026-12-05"],
    ["?from=2026-11-05T00:30:00+02:00", "2026-11-04", "2026-12-05"],
    ["?to=2026-12-01T00:00:00.000Z", OLDEST, "2026-12-01"],
    ["?from=2025-11-01", OLDEST, "2026-12-05"],
    ["?from=2025-10-31", OLDEST, "2026-12-05"],
    ["?from=2020-01-01&to=2999-01-01", OLDEST, "2026-12-05"],
  ])("%s asks for %s to %s", async (query, from, to) => {
    await read(query);
    const { searchParams } = new URL(h.upstream()[0].url);
    expect(Object.fromEntries(searchParams)).toEqual({ from, to });
  });

  it.each([
    "?from=2026-12-03&to=2026-12-01",
    "?from=2026-12-06",
    "?to=2025-10-31",
  ])("%s has no counts, and doesn't ask", async (query) => {
    expect((await read(query)).usage.total).toEqual([]);
    expect(h.upstream()).toEqual([]);
  });

  it.each([
    "from=yesterday",
    "to=yesterday",
    "from=2026-02-30",
    "to=2026-13-01",
    "from=2026-11-05T25:00:00Z",
    "from=1764900000000",
  ])("%s gets 400", async (query) => {
    const res = await h.get(`${PATH}?${query}`);
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as {
      error: { code: string; message: string };
    };
    expect(error.code).toBe("INVALID_ARGUMENT");
    expect(error.message).toMatch(/^(from|to) must be a date/);
    expect(h.upstream()).toEqual([]);
  });
});
