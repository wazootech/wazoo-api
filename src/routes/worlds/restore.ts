import { getWorld, undeleteWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../../env";
import type { Database } from "../../lib/db";
import { roomForWorld, storageLocationOf } from "../../lib/storage-location";
import { worldsAdminClient } from "../../lib/worlds-client";
import { restoreRefusal, type RestoreRefusal } from "./restore-refusal";
import type { WorldRow } from "./shared";

/**
 * claimRestore marks a deleted world active if the account has room for it. The
 * count is part of the update, so parallel restores and creates can't pass the
 * limit together. Resolves false at the limit, or if the platform suspended the
 * world. Omit maxWorlds for an admin, who may restore it in both cases.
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
      "UPDATE worlds SET state = 'active', suspended_by_platform = 0, delete_time = NULL, expire_time = NULL, update_time = ? WHERE user_uid = ? AND world_id = ? AND state = 'deleted'" +
        (room ? ` AND suspended_by_platform = 0 AND ${room.sql}` : ""),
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
      "UPDATE worlds SET state = 'deleted', suspended_by_platform = ?, delete_time = ?, expire_time = ?, update_time = ? WHERE user_uid = ? AND world_id = ? AND update_time = ?",
    )
    .bind(
      world.suspended_by_platform ?? 0,
      world.delete_time ?? null,
      world.expire_time ?? null,
      world.update_time ?? claimedAt,
      world.user_uid,
      world.world_id,
      claimedAt,
    )
    .run();
}

/**
 * restoreInWorldsApi restores the world's data. `active` means that it was not
 * deleted there: an earlier restore worked and its reply was lost, or nobody
 * deleted it.
 */
export async function restoreInWorldsApi(
  env: Bindings,
  worldId: string,
): Promise<"restored" | "active" | RestoreRefusal> {
  const request = { client: worldsAdminClient(env), path: { worldId } };
  const restored = await undeleteWorld(request);
  if (!restored.error) return "restored";
  const { data, response } = await getWorld(request);
  return data?.state === "active"
    ? "active"
    : restoreRefusal(restored, response?.status !== 404);
}
