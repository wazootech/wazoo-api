import type { Bindings } from "../../env";
import { db, id, now } from "../db";
import { isTableMissing } from "./sign-ins";
import type { AccessReport } from "./tokens";

/** Longer than we use an access. Until then we may still end it. */
const IN_USE_MS = 60_000;

/**
 * whileNoted does `work` with a sign-in, and keeps a note of it unless its
 * access surely ended. The note is written first, so that it is there when the
 * server stops halfway. It has no part of the access.
 */
export async function whileNoted<T>(
  env: Bindings,
  userUid: string,
  report: AccessReport,
  work: () => Promise<T>,
): Promise<T> {
  const uid = id();
  await db(env)
    .prepare(
      "INSERT INTO cloudflare_open_access (uid, user_uid, start_time) VALUES (?, ?, ?)",
    )
    .bind(uid, userUid, now())
    .run();
  try {
    return await work();
  } finally {
    if (!report.mayRemain) {
      await db(env)
        .prepare("DELETE FROM cloudflare_open_access WHERE uid = ?")
        .bind(uid)
        .run()
        // The user then gets a warning too many, which is better than no setup.
        .catch(() => console.error("could not delete the note of a sign-in"));
    }
  }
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
