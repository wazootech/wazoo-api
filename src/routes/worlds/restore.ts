import { getWorld, undeleteWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../../env";
import type { Database } from "../../lib/db";
import { RESTORING } from "../../lib/deleted-worlds";
import { roomForWorld, storageLocationOf } from "../../lib/storage-location";
import { worldsAdminClient } from "../../lib/worlds-client";
import { restoreRefusal, type RestoreRefusal } from "./restore-refusal";
import type { WorldRow } from "./shared";

/**
 * claimRestore marks a deleted world active if the account has room for it, and
 * RESTORING until endRestore, so that nobody records its old deletion again. The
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
      "UPDATE worlds SET state = 'active', suspended_by_platform = 0, purge_status = ?, delete_time = NULL, expire_time = NULL, update_time = ? WHERE user_uid = ? AND world_id = ? AND state = 'deleted'" +
        (room ? ` AND suspended_by_platform = 0 AND ${room.sql}` : ""),
    )
    .bind(RESTORING, at, world.user_uid, world.world_id, ...(room?.args ?? []))
    .run();
  return changes > 0;
}

/**
 * holdRestore is claimRestore for a world that is deleted only in worlds-api. It
 * is active here and has a place, so restoring it takes no other one. Resolves
 * false if the world changed since it was read: it may be recorded as deleted by
 * now, and have no place.
 */
export async function holdRestore(
  database: Database,
  world: WorldRow,
  at: string,
): Promise<boolean> {
  const { changes } = await database
    .prepare(
      "UPDATE worlds SET purge_status = ?, update_time = ? WHERE user_uid = ? AND world_id = ? AND state = 'active' AND update_time = ? AND purge_status = ?",
    )
    .bind(
      RESTORING,
      at,
      world.user_uid,
      world.world_id,
      world.update_time ?? "",
      world.purge_status ?? "",
    )
    .run();
  return changes > 0;
}

/**
 * endRestore lets the state of a world follow worlds-api again. Only one restore
 * of a world runs at a time, so the mark is ours, also if the world was renamed.
 */
export async function endRestore(
  database: Database,
  world: WorldRow,
): Promise<void> {
  await database
    .prepare(
      "UPDATE worlds SET purge_status = 'none' WHERE user_uid = ? AND world_id = ? AND purge_status = ?",
    )
    .bind(world.user_uid, world.world_id, RESTORING)
    .run();
}

/**
 * releaseRestore puts a world back as it was when worlds-api did not restore it,
 * unless someone suspended it meanwhile.
 */
export async function releaseRestore(
  database: Database,
  world: WorldRow,
  claimedAt: string,
): Promise<void> {
  await database
    .prepare(
      "UPDATE worlds SET state = 'deleted', suspended_by_platform = ?, purge_status = ?, delete_time = ?, expire_time = ?, update_time = ? WHERE user_uid = ? AND world_id = ? AND state = 'active' AND purge_status = ?",
    )
    .bind(
      world.suspended_by_platform ?? 0,
      world.purge_status ?? "pending",
      world.delete_time ?? null,
      world.expire_time ?? null,
      world.update_time ?? claimedAt,
      world.user_uid,
      world.world_id,
      RESTORING,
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
  if (!restored.error && restored.response?.ok) return "restored";
  const read = await getWorld(request);
  return read.data?.state === "active"
    ? "active"
    : restoreRefusal(restored, read);
}
