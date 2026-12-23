import type { Bindings } from "../env";
import { id, type BatchStatement } from "./db";

/** NewAccountCap is how many accounts may exist that were created since a time. */
export interface NewAccountCap {
  max: number;
  /** In the format of `users.create_time`, so that the two compare as text. */
  since: string;
}

const HEALTH_PREFIX = "health+";
const HEALTH_DOMAIN = "@wazoo.dev";
const HEALTH_LIKE = `${HEALTH_PREFIX}%${HEALTH_DOMAIN}`;

/** Marks a deleted account that still takes a place. It names no person. */
const HOLD_ACTION = "users.holdPlace";
/** worlds-api erases a world in the daily sweep after its 30 days. */
const HOLD_MS = 31 * 24 * 60 * 60 * 1000;
const holdStart = () => new Date(Date.now() - HOLD_MS).toISOString();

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
 * Deleted accounts count while `holdPlace` says that their worlds are stored.
 */
export function cappedEmail(
  email: string,
  cap: NewAccountCap | null,
): { sql: string; args: unknown[] } {
  if (!cap || isHealthAccount(email)) return { sql: "?", args: [email] };
  return {
    sql: `CASE WHEN (SELECT COUNT(*) FROM users WHERE create_time >= ? AND email NOT LIKE ?)
      + (SELECT COUNT(*) FROM admin_audit_events WHERE action = ? AND create_time >= ?) < ? THEN ? END`,
    args: [cap.since, HEALTH_LIKE, HOLD_ACTION, holdStart(), cap.max, email],
  };
}

/** isCapReached tells the refusal above from any other failed write. */
export function isCapReached(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("NOT NULL constraint failed: users.email")
  );
}

/**
 * holdPlace keeps the place of an account that is about to be deleted for as
 * long as worlds-api stores its worlds. Otherwise deleting an account and
 * signing up again would get around the cap. An account that was not counted,
 * or has nothing stored, holds none. Run it in the batch that deletes the user.
 */
export function holdPlace(env: Bindings, userUid: string): BatchStatement[] {
  const cap = newAccountCap(env);
  if (!cap) return [];
  return [
    {
      sql: `INSERT INTO admin_audit_events (uid, action, target_resource_name, outcome)
        SELECT ?, ?, 'users/' || uid, 'SUCCESS' FROM users
        WHERE uid = ? AND create_time >= ? AND email NOT LIKE ? AND EXISTS (
          SELECT 1 FROM worlds WHERE user_uid = users.uid AND (delete_time IS NULL OR delete_time >= ?))`,
      args: [id(), HOLD_ACTION, userUid, cap.since, HEALTH_LIKE, holdStart()],
    },
  ];
}
