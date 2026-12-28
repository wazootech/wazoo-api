import type { Bindings } from "../env";
import { isTableMissing } from "./cloudflare/sign-ins";
import { db, now } from "./db";
import { ERASE_NAME } from "./deleted-worlds";

/** How long a user is told that an access may still be open. */
const NOTE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * NAMES_KEPT_BEFORE leaves the worlds alone whose restore time ended before this
 * job came. Erasing their names too is a decision of its own. It does not hold for
 * ERASE_NAME: worlds-api may tell us only later that such a time was earlier.
 */
export const NAMES_KEPT_BEFORE = "2027-01-01T00:00:00.000Z";

/** The most limit entries that one run deletes. The next run deletes more. */
export const MAX_LIMITS_DELETED = 10_000;

/**
 * cleanUpPrivateData deletes sign-ins that nobody finished, old notes of an
 * access, and the names of worlds that can't be restored any more, for which
 * their ID takes its place. It also deletes the entries of rate limits that
 * ended, whose keys can hold an IP address, a hash of an email or a user ID.
 */
export async function cleanUpPrivateData(env: Bindings): Promise<void> {
  const time = now();
  const notesUntil = new Date(Date.now() - NOTE_MS).toISOString();
  const run = (sql: string, ...values: (string | number)[]) =>
    db(env)
      .prepare(sql)
      .bind(...values)
      .run();
  const unlessMissing = (error: unknown) => {
    if (!isTableMissing(error)) throw error;
  };
  await run(
    "DELETE FROM cloudflare_sign_ins WHERE expire_time <= ?",
    time,
  ).catch(unlessMissing);
  await run(
    "DELETE FROM cloudflare_open_access WHERE start_time <= ?",
    notesUntil,
  ).catch(unlessMissing);
  await run(
    "UPDATE worlds SET display_name = world_id WHERE state = 'deleted' AND (expire_time >= ? OR purge_status = ?) AND expire_time <= ? AND display_name != world_id",
    NAMES_KEPT_BEFORE,
    ERASE_NAME,
    time,
  );
  // As in rateLimit, an entry still counts in the millisecond that it ends. One
  // that ended counts as no entry there, so deleting it changes no limit.
  await run(
    "DELETE FROM rate_limit_entries WHERE key IN (SELECT key FROM rate_limit_entries WHERE reset_at_ms < ? LIMIT ?)",
    Date.now(),
    MAX_LIMITS_DELETED,
  );
}
