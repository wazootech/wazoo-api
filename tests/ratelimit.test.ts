import { expect, it, vi, afterEach } from "vitest";
import { api, useWorldsHarness } from "./helpers/worlds-harness";
const h = useWorldsHarness();
afterEach(() => vi.restoreAllMocks());

it("reports the real verification window and resets after expiry", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100000);
  const verify = () =>
    api(
      "/v1/auth/verify",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://console.wazoo.dev",
        },
        body: JSON.stringify({ email: "test@example.com", code: "test" }),
      },
      h.env,
    );
  const first = await verify();
  expect(first.headers.get("RateLimit-Policy")).toBe('"verify";q=10;w=60');
  expect(first.headers.get("RateLimit")).toBe('"verify";a=9;w=60');
  expect(first.headers.get("Access-Control-Expose-Headers")).toContain(
    "RateLimit",
  );
  clock.mockReturnValue(143001);
  for (let i = 1; i < 10; i++)
    expect((await verify()).headers.has("Retry-After")).toBe(false);
  const blocked = await verify();
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("RateLimit")).toBe('"verify";a=0;w=17');
  expect(blocked.headers.get("Retry-After")).toBe("17");
  clock.mockReturnValue(160001);
  expect((await verify()).headers.get("RateLimit")).toBe('"verify";a=9;w=60');
});
it("keeps login responses uniform after the limit", async () => {
  for (let i = 1; i <= 6; i++) {
    const res = await api(
      "/v1/auth/login",
      { method: "POST", body: JSON.stringify({ email: "test@example.com" }) },
      h.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("RateLimit-Policy")).toBe('"login";q=5;w=60');
    expect(res.headers.get("RateLimit")).toContain(
      `"login";a=${Math.max(0, 5 - i)};`,
    );
  }
});
