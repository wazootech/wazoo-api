import type { Bindings } from "../../env";
import { db } from "../db";
import { readStorageId } from "../storage-id";

/** How many worlds the hourly job asks about at once, and how long that may take. */
const LIMITS = { worlds: 20, maxMs: 60_000 };

/**
 * fillStorageIds looks up which database has a world, when that failed as the
 * world was made. Without it, the world could never be removed after its
 * database was lost. One that worlds-api doesn't know keeps no ID.
 */
export async function fillStorageIds(env: Bindings): Promise<void> {
  const deadline = AbortSignal.timeout(LIMITS.maxMs);
  const { results } = await db(env)
    .prepare(
      `SELECT world_id FROM worlds
       WHERE storage_location = 'CLOUDFLARE' AND storage_id IS NULL AND state != 'deleted'
       ORDER BY RANDOM() LIMIT ${LIMITS.worlds}`,
    )
    .all<{ world_id: string }>();
  for (const { world_id: worldId } of results) {
    if (deadline.aborted) return;
    const storageId = await readStorageId(env, worldId, deadline);
    if (!storageId) continue;
    await db(env)
      .prepare(
        "UPDATE worlds SET storage_id = ? WHERE world_id = ? AND storage_id IS NULL",
      )
      .bind(storageId, worldId)
      .run();
  }
}
