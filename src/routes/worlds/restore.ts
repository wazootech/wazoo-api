import type { Database } from "../../lib/db";
import { roomForWorld, storageLocationOf } from "../../lib/storage-location";
import type { WorldRow } from "./shared";

/**
 * claimRestore marks a deleted world active if the account has room for it. The
 * count is part of the update, so parallel restores and creates can't pass the
 * limit together. Resolves false at the limit. Omit maxWorlds for no limit.
 */
export async function claimRestore(
  database: Database,
  world: WorldRow,
  at: string,
  maxWorlds?: number,
): Promise<boolean> {
  const room =
    maxWorlds === undefined
      ? undefined
      : roomForWorld(
          world.user_uid,
          storageLocationOf(world.storage_location),
          maxWorlds,
        );
  const { changes } = await database
    .prepare(
      "UPDATE worlds SET state = 'active', delete_time = NULL, expire_time = NULL, update_time = ? WHERE user_uid = ? AND world_id = ? AND state = 'deleted'" +
        (room ? ` AND ${room.sql}` : ""),
    )
    .bind(at, world.user_uid, world.world_id, ...(room?.args ?? []))
    .run();
  return changes > 0;
}

/** releaseRestore puts a world back as it was when worlds-api did not restore it. */
export async function releaseRestore(
  database: Database,
  world: WorldRow,
  claimedAt: string,
): Promise<void> {
  await database
    .prepare(
      "UPDATE worlds SET state = 'deleted', delete_time = ?, expire_time = ?, update_time = ? WHERE user_uid = ? AND world_id = ? AND update_time = ?",
    )
    .bind(
      world.delete_time ?? null,
      world.expire_time ?? null,
      world.update_time ?? claimedAt,
      world.user_uid,
      world.world_id,
      claimedAt,
    )
    .run();
}
