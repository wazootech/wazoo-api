import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { ENDED_LIMITS } from "../src/lib/ended-limits";
import { rateLimit } from "../src/lib/ratelimit";
import { api, useWorldsHarness } from "./helpers/worlds-harness";

const h = useWorldsHarness();
const START = Date.parse("2027-01-01T00:00:00Z");
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

beforeEach(async () => {
  await h.env.DB.prepare("DELETE FROM rate_limit_entries").run();
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

async function hourlyAt(ms: number) {
  vi.setSystemTime(START + ms);
  await worker.scheduled({}, h.env);
}
async function keys() {
  const { results } = await h.env.DB.prepare(
    "SELECT key FROM rate_limit_entries ORDER BY key",
  ).all<{ key: string }>();
  return results.map(({ key }) => key);
}
const login = () =>
  api(
    "/v1/auth/login",
    {
      method: "POST",
      headers: { "cf-connecting-ip": "203.0.113.7" },
      body: JSON.stringify({ email: "someone@example.com" }),
    },
    h.env,
  );

it("deletes the IP address and the email hash once their limits ended", async () => {
  await login();
  const both = [
    expect.stringMatching(/^login:email:[0-9a-f]{64}$/),
    "login:ip:203.0.113.7",
  ];
  expect(await keys()).toEqual(both);
  // A limit still counts in the millisecond that it ends.
  await hourlyAt(MINUTE_MS);
  expect(await keys()).toEqual(both);
  await hourlyAt(MINUTE_MS + 1);
  expect(await keys()).toEqual(both.slice(0, 1));
  await hourlyAt(HOUR_MS);
  expect(await keys()).toEqual(both.slice(0, 1));
  await hourlyAt(HOUR_MS + 1);
  expect(await keys()).toEqual([]);
});

it("keeps blocking someone over a limit that has not ended", async () => {
  const over = () => rateLimit(h.env, "k", 1, HOUR_MS);
  expect(await over()).toBe(false);
  expect(await over()).toBe(true);
  await hourlyAt(HOUR_MS);
  expect(await over()).toBe(true);
  await hourlyAt(HOUR_MS + 1);
  expect(await over()).toBe(false);
});

it("deletes a limited number in one run, and the rest in the next", async () => {
  const most = ENDED_LIMITS.atOnce * ENDED_LIMITS.statements;
  await h.env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i <= ?)
     INSERT INTO rate_limit_entries (key, reset_at_ms) SELECT 'old:' || i, 1 FROM n`,
  )
    .bind(most)
    .run();
  await rateLimit(h.env, "new", 1, HOUR_MS);
  expect(await keys()).toHaveLength(most + 2);
  await hourlyAt(0);
  expect(await keys()).toHaveLength(2);
  await hourlyAt(0);
  expect(await keys()).toEqual(["new"]);
});

it("deletes once when little ended, also when another job fails", async () => {
  await rateLimit(h.env, "old", 1, 1);
  const original = h.env.DB.prepare.bind(h.env.DB);
  let deletes = 0;
  const prepare = vi.spyOn(h.env.DB, "prepare").mockImplementation((sql) => {
    if (sql.startsWith("UPDATE worlds")) throw new Error("busy");
    const statement = original(sql);
    if (!sql.startsWith("DELETE FROM rate_limit_entries")) return statement;
    const bind: typeof statement.bind = (...values) => {
      // db() also binds nothing, for statements that it doesn't run.
      if (values.length) deletes++;
      return statement.bind(...values);
    };
    return { ...statement, bind } as typeof statement;
  });
  await expect(hourlyAt(2)).rejects.toThrow("busy");
  prepare.mockRestore();
  expect(deletes).toBe(1);
  expect(await keys()).toEqual([]);
});
