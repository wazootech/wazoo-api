import type { Bindings } from "../env";
import { sha256Hex } from "./crypto";
import { rateLimit } from "./ratelimit";

const HOUR_MS = 60 * 60 * 1000;

/** Codes sent to, and codes tried for, one mailbox per hour. */
const HOURLY_LIMITS = { login: 5, verify: 10 } as const;

/**
 * emailRateLimit reports whether a mailbox is over its hourly limit, whichever
 * IPs the requests come from. `me+tag@` counts as `me@`, since both reach one
 * inbox. The key is a hash, so the table holds no addresses.
 */
export async function emailRateLimit(
  env: Bindings,
  action: keyof typeof HOURLY_LIMITS,
  email: string,
): Promise<boolean> {
  const mailbox = email.replace(/\+[^@]*(?=@)/, "");
  const key = `${action}:email:${await sha256Hex(mailbox)}`;
  return rateLimit(env, key, HOURLY_LIMITS[action], HOUR_MS);
}
