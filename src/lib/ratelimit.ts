import type { Context } from "hono";
import type { AppEnv } from "../env";
import { db } from "./db";

type RateLimitPolicy = "login" | "verify";

/** rateLimit reports the fixed window used to decide this request. */
export async function rateLimit(
  c: Context<AppEnv>,
  policy: RateLimitPolicy,
  max: number,
  windowMs: number,
): Promise<boolean> {
  const ip =
    c.req.header("cf-connecting-ip") ??
    c.req.header("x-forwarded-for") ??
    "unknown";
  const key = `${policy}:ip:${ip}`;
  const database = db(c.env);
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

  if (!row) return false;
  const seconds = Math.max(1, Math.ceil((row.reset_at_ms - Date.now()) / 1000));
  const available = Math.max(0, max - row.count);
  c.header("RateLimit-Policy", `"${policy}";q=${max};w=${windowMs / 1000}`);
  c.header("RateLimit", `"${policy}";a=${available};w=${seconds}`);
  if (row.count > max && policy === "verify")
    c.header("Retry-After", String(seconds));
  return row.count > max;
}
