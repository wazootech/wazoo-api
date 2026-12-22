import type { Bindings } from "../env";
import { sha256Hex } from "./crypto";
import { rateLimit } from "./ratelimit";

const HOUR_MS = 60 * 60 * 1000;

/** Codes sent to, and codes tried for, one mailbox per hour. */
const HOURLY_LIMITS = { login: 5, verify: 10 } as const;

/**
 * mailboxOf returns one name for the addresses that reach the same inbox:
 * without a `+tag`, and for Gmail without dots or the googlemail.com name. It
 * is only for limits. Accounts are always looked up by the exact address.
 */
export function mailboxOf(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 0) return email;
  const [name] = email.slice(0, at).split("+", 1);
  const domain = email.slice(at + 1);
  return domain === "gmail.com" || domain === "googlemail.com"
    ? `${name.replaceAll(".", "")}@gmail.com`
    : `${name}@${domain}`;
}

/**
 * emailRateLimit reports whether a mailbox is over its hourly limit, whichever
 * IPs the requests come from. The key is a hash, so the table holds no
 * addresses.
 */
export async function emailRateLimit(
  env: Bindings,
  action: keyof typeof HOURLY_LIMITS,
  email: string,
): Promise<boolean> {
  const key = `${action}:email:${await sha256Hex(mailboxOf(email))}`;
  return rateLimit(env, key, HOURLY_LIMITS[action], HOUR_MS);
}
