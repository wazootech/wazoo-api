import type { Bindings } from "../env";

/** NewAccountCap is how many accounts may exist that were created since a time. */
export interface NewAccountCap {
  max: number;
  /** In the format of `users.create_time`, so that the two compare as text. */
  since: string;
}

const HEALTH_PREFIX = "health+";
const HEALTH_DOMAIN = "@wazoo.dev";

/**
 * newAccountCap reads the cap from the settings, or null when it is not set. A
 * value that can't be read closes sign-up instead of opening it to everyone.
 */
export function newAccountCap(env: Bindings): NewAccountCap | null {
  if (env.MAX_NEW_ACCOUNTS === undefined) return null;
  const max = String(env.MAX_NEW_ACCOUNTS).trim();
  const since = new Date(env.NEW_ACCOUNTS_SINCE ?? "");
  if (!/^\d{1,9}$/.test(max) || Number.isNaN(since.getTime())) {
    console.error(
      "[sign-up] MAX_NEW_ACCOUNTS or NEW_ACCOUNTS_SINCE is invalid; refusing new accounts",
    );
    return { max: 0, since: "" };
  }
  return { max: Number(max), since: since.toISOString() };
}

/**
 * isHealthAccount spots the accounts that `health:beta` makes, which have no
 * part in the cap. It is safe on an address alone: every sign-up path proves
 * that the person reads its mail, and only we read mail at wazoo.dev.
 */
export function isHealthAccount(email: string): boolean {
  return email.startsWith(HEALTH_PREFIX) && email.endsWith(HEALTH_DOMAIN);
}

/**
 * cappedEmail is the SQL value for the email of a new account. At the cap it is
 * NULL, which the column refuses, so the whole transaction is undone. The count
 * is part of the insert: parallel sign-ups can't both take the last place.
 * Deleted accounts have no row, so they give their place back.
 */
export function cappedEmail(
  email: string,
  cap: NewAccountCap | null,
): { sql: string; args: unknown[] } {
  if (!cap || isHealthAccount(email)) return { sql: "?", args: [email] };
  return {
    sql: "CASE WHEN (SELECT COUNT(*) FROM users WHERE create_time >= ? AND email NOT LIKE ?) < ? THEN ? END",
    args: [cap.since, `${HEALTH_PREFIX}%${HEALTH_DOMAIN}`, cap.max, email],
  };
}

/** isCapReached tells the refusal above from any other failed write. */
export function isCapReached(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("NOT NULL constraint failed: users.email")
  );
}
