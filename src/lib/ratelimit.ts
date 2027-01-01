import type { Context } from "hono";
import type { AppEnv, Bindings } from "../env";
import { db } from "./db";

type RateLimitPolicy = "login" | "verify";

/** The counter and window end recorded for one rate-limit check. */
type RateLimitWindow = {
  limited: boolean;
  count: number;
  resetAtMs: number;
};

/** rateLimit reports whether `key` is over `max` requests in `windowMs`. */
export async function rateLimit(
  env: Bindings,
  key: string,
  max: number,
  windowMs: number,
): Promise<boolean> {
  return (await rateLimitWindow(env, key, max, windowMs))?.limited ?? false;
}

/** rateLimitWindow records one request and returns the window used to decide it. */
async function rateLimitWindow(
  env: Bindings,
  key: string,
  max: number,
  windowMs: number,
): Promise<RateLimitWindow | null> {
  const database = db(env);
  const now = Date.now();
  const resetAt = now + windowMs;

  const row = await database
    .prepare(
      `INSERT INTO rate_limit_entries (key, count, reset_at_ms)
       VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN reset_at_ms < ? THEN 1 ELSE count + 1 END,
         reset_at_ms = CASE WHEN reset_at_ms < ? THEN ? ELSE reset_at_ms END
       RETURNING count, reset_at_ms`,
    )
    .bind(key, resetAt, now, now, resetAt)
    .first<{ count: number; reset_at_ms: number }>();

  if (!row) return null;
  return {
    limited: row.count > max,
    count: row.count,
    resetAtMs: row.reset_at_ms,
  };
}

/**
 * authIpRateLimit applies the per-IP authentication limit and reports that
 * window in response headers. The address comes only from `cf-connecting-ip`.
 */
export async function authIpRateLimit(
  c: Context<AppEnv>,
  policy: RateLimitPolicy,
  max: number,
  windowMs: number,
): Promise<boolean> {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const window = await rateLimitWindow(
    c.env,
    `${policy}:ip:${ip}`,
    max,
    windowMs,
  );
  if (!window) return false;
  const seconds = Math.max(
    1,
    Math.ceil((window.resetAtMs - Date.now()) / 1000),
  );
  const available = Math.max(0, max - window.count);
  c.header("RateLimit-Policy", `"${policy}";q=${max};w=${windowMs / 1000}`);
  c.header("RateLimit", `"${policy}";a=${available};w=${seconds}`);
  if (window.limited && policy === "verify")
    c.header("Retry-After", String(seconds));
  return window.limited;
}
