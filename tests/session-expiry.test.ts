import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/env";
import { issueSessionToken } from "../src/routes/auth/session-token";
import { api, useWorldsHarness } from "./helpers/worlds-harness";

const h = useWorldsHarness();
const DAY_MS = 24 * 60 * 60 * 1000;

afterEach(() => vi.useRealTimers());

it("ends a session from an emailed code after 30 days", async () => {
  const { uid } = (await h.env.DB.prepare("SELECT uid FROM users").first<{
    uid: string;
  }>())!;
  const mint = new Hono<AppEnv>().post("/", (c) => issueSessionToken(c, uid));
  const res = await mint.request("/", { method: "POST" }, h.env);
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const start = Date.now();
  const statusAfter = async (days: number) => {
    vi.useFakeTimers({ now: start + days * DAY_MS, toFake: ["Date"] });
    const headers = { authorization: `Bearer ${token}` };
    return (await api("/v1/users/me", { headers }, h.env)).status;
  };
  expect(await statusAfter(29)).toBe(200);
  expect(await statusAfter(31)).toBe(401);
});
