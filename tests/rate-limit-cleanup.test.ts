import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { MAX_LIMITS_DELETED } from "../src/lib/privacy-cleanup";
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
  await h.env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i <= ?)
     INSERT INTO rate_limit_entries (key, reset_at_ms) SELECT 'old:' || i, 1 FROM n`,
  )
    .bind(MAX_LIMITS_DELETED)
    .run();
  await rateLimit(h.env, "new", 1, HOUR_MS);
  expect(await keys()).toHaveLength(MAX_LIMITS_DELETED + 2);
  await hourlyAt(0);
  expect(await keys()).toHaveLength(2);
  await hourlyAt(0);
  expect(await keys()).toEqual(["new"]);
});
