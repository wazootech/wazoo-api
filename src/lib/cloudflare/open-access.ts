import type { Bindings } from "../../env";
import { db, id, now } from "../db";
import { isTableMissing } from "./sign-ins";
import type { AccessReport } from "./tokens";

/** Longer than we use an access. Until then we may still end it. */
const IN_USE_MS = 60_000;

/**
 * noteAccess notes that we are about to use an access. Call it before that, so
 * that the note is there when the server stops halfway. It has no part of the
 * access. Then call what it returns, which deletes the note unless the access may
 * still be open.
 */
export async function noteAccess(
  env: Bindings,
  userUid: string,
  report: AccessReport,
): Promise<() => Promise<void>> {
  const uid = id();
  await db(env)
    .prepare(
      "INSERT INTO cloudflare_open_access (uid, user_uid, start_time) VALUES (?, ?, ?)",
    )
    .bind(uid, userUid, now())
    .run();
  return async () => {
    if (report.mayRemain) return;
    await db(env)
      .prepare("DELETE FROM cloudflare_open_access WHERE uid = ?")
      .bind(uid)
      .run()
      // The user then gets a warning too many, which is better than no setup.
      .catch(() => console.error("could not delete the note of a sign-in"));
  };
}

/** accessUnconfirmedTime is when the user last signed in with an access that we don't know to have ended. */
export async function accessUnconfirmedTime(
  env: Bindings,
  userUid: string,
): Promise<string | null> {
  const until = new Date(Date.now() - IN_USE_MS).toISOString();
  try {
    const row = await db(env)
      .prepare(
        "SELECT MAX(start_time) AS time FROM cloudflare_open_access WHERE user_uid = ? AND start_time <= ?",
      )
      .bind(userUid, until)
      .first<{ time: string | null }>();
    return row?.time ?? null;
  } catch (error) {
    if (isTableMissing(error)) return null;
    throw error;
  }
}
