import { HTTPException } from "hono/http-exception";
import type { Database } from "../../lib/db";
import { roomForWorld, type StorageLocation } from "../../lib/storage-location";

function isDuplicateWorldIdError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /UNIQUE constraint failed: (?:worlds\.world_id|worlds\.user_uid, worlds\.world_id)/i.test(
    message,
  );
}

export interface NewWorldRow {
  worldId: string;
  userUid: string;
  displayName: string;
  region: string;
  now: string;
  /** Where worlds-api stored the world, when it said so. */
  storageLocation?: StorageLocation;
  /** worlds-api's ID of the database that has the world. Never shown to users. */
  storageId?: string;
  /**
   * Cap on the account's worlds on our storage. When set, the count and the insert are
   * one SQL statement, so concurrent creates cannot both pass a stale count
   * (wazoo-api#150). Omit to insert unconditionally (admin quota bypass).
   */
  maxWorlds?: number;
}

const COLUMNS =
  "world_id, user_uid, display_name, region, storage_location, storage_id, create_time, update_time";

/** Inserts the world row; resolves false at the cap or during account deletion. */
export async function insertWorldRow(
  database: Database,
  w: NewWorldRow,
): Promise<boolean> {
  const values = [
    w.worldId,
    w.userUid,
    w.displayName,
    w.region,
    w.storageLocation ?? null,
    w.storageId || null,
    w.now,
    w.now,
  ];
  const room =
    w.maxWorlds === undefined
      ? undefined
      : roomForWorld(w.userUid, w.storageLocation, w.maxWorlds);
  // A create already in flight must lose to a confirmed account deletion.
  const sql =
    `INSERT INTO worlds (${COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM users WHERE uid = ? AND state != 'deleting'` +
    (room ? ` AND ${room.sql}` : "");
  const args = [...values, w.userUid, ...(room?.args ?? [])];
  try {
    const { changes } = await database
      .prepare(sql)
      .bind(...args)
      .run();
    return changes > 0;
  } catch (error) {
    if (isDuplicateWorldIdError(error)) {
      throw new HTTPException(409, { message: "World ID already exists" });
    }
    throw error;
  }
}
