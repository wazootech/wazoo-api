import type { Bindings } from "../env";
import { db } from "./db";

/** The most entries that one statement deletes, and statements in one run. */
export const ENDED_LIMITS = { atOnce: 10_000, statements: 10 } as const;

/**
 * deleteEndedLimits deletes the entries of rate limits that ended. Their keys
 * can hold an IP address, a hash of an email or a user ID. As in rateLimit, an
 * entry still counts in the millisecond that it ends. One that ended counts as
 * no entry there, so deleting it changes no limit.
 */
export async function deleteEndedLimits(env: Bindings): Promise<void> {
  for (let n = 0; n < ENDED_LIMITS.statements; n++) {
    const { changes } = await db(env)
      .prepare(
        "DELETE FROM rate_limit_entries WHERE key IN (SELECT key FROM rate_limit_entries WHERE reset_at_ms < ? LIMIT ?)",
      )
      .bind(Date.now(), ENDED_LIMITS.atOnce)
      .run();
    if (changes < ENDED_LIMITS.atOnce) return;
  }
}
