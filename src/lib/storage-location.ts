import { z } from "@hono/zod-openapi";
import type { Database } from "./db";
import { MAX_WORLDS } from "./world-limit";

/** StorageLocationSchema is where a world's data is: with Wazoo, or in the account owner's Cloudflare account. */
export const StorageLocationSchema = z.enum(["WAZOO", "CLOUDFLARE"]).openapi({
  description:
    "Where the World's data is stored: `WAZOO` for our storage, `CLOUDFLARE` for the Cloudflare account of its owner. Absent when it was not recorded.",
});

/** StorageLocation is a place where worlds-api can store a world. */
export type StorageLocation = z.infer<typeof StorageLocationSchema>;

/** storageLocationOf reads the place worlds-api sent or we stored; undefined when absent or unknown. */
export function storageLocationOf(value: unknown): StorageLocation | undefined {
  return StorageLocationSchema.safeParse(value).data;
}

/**
 * nextStorageLocation is where worlds-api will store the next world of an
 * account: in its own Cloudflare account while one is connected, also when that
 * can't be reached. It is for checks before a create. What counts afterwards is
 * the place worlds-api answers with.
 */
export async function nextStorageLocation(
  database: Database,
  userUid: string,
): Promise<StorageLocation> {
  try {
    const connected = await database
      .prepare(
        "SELECT 1 FROM cloudflare_connections WHERE user_uid = ? AND connect_time IS NOT NULL AND disconnect_time IS NULL",
      )
      .bind(userUid)
      .first();
    return connected ? "CLOUDFLARE" : "WAZOO";
  } catch (error) {
    // The table comes with the connections themselves (wazoo-api#247).
    if (error instanceof Error && /no such table/.test(error.message)) {
      return "WAZOO";
    }
    throw error;
  }
}

/** WorldCounts is how many worlds an account has that are not deleted. */
export interface WorldCounts extends Record<string, unknown> {
  total: number;
  /** The ones on our storage. A world with no recorded place is one of them. */
  ours: number;
}

/** worldCounts counts the worlds of an account, by the place they are stored in. */
export async function worldCounts(
  database: Database,
  userUid: string,
): Promise<WorldCounts> {
  const row = await database
    .prepare(
      "SELECT COUNT(*) AS total, COUNT(CASE WHEN storage_location = 'CLOUDFLARE' THEN NULL ELSE 1 END) AS ours FROM worlds WHERE user_uid = ? AND state != 'deleted'",
    )
    .bind(userUid)
    .first<WorldCounts>();
  return row ?? { total: 0, ours: 0 };
}

/**
 * roomForWorld is an SQL condition, and its arguments, that holds while an
 * account has room for one more world stored in `location`. All worlds count
 * toward MAX_WORLDS, and the ones on our storage also toward `maxOurs`. Put it
 * in the statement that adds the world, so parallel requests can't pass it.
 */
export function roomForWorld(
  userUid: string,
  location: StorageLocation | undefined,
  maxOurs: number,
): { sql: string; args: (string | number)[] } {
  const count =
    "(SELECT COUNT(*) FROM worlds WHERE user_uid = ? AND state != 'deleted'";
  const total = `${count}) < ?`;
  if (location === "CLOUDFLARE") {
    return { sql: total, args: [userUid, MAX_WORLDS] };
  }
  return {
    sql: `${total} AND ${count} AND storage_location IS NOT 'CLOUDFLARE') < ?`,
    args: [userUid, MAX_WORLDS, userUid, maxOurs],
  };
}
