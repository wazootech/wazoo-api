import { z } from "@hono/zod-openapi";
import type { Bindings } from "../env";
import { all, db, now } from "./db";
import { worldsApiBase } from "./worlds-client";

/** The most worlds that worlds-api answers for at once. */
const MAX_IDS = 100;
/** How long a request may wait for worlds-api. */
const ASK_MS = 3_000;
/** How long a restore keeps its world for itself, should it never finish. */
const RESTORE_MS = 5 * 60 * 1000;

/**
 * RESTORING is the purge_status of a world while worlds-api restores it. In that
 * time worlds-api may still answer that the world is deleted.
 */
export const RESTORING = "restoring";

/**
 * ERASE_NAME is the purge_status of a deleted world whose dates we recorded. The
 * hourly job erases its name after its restore time, however early that was.
 */
export const ERASE_NAME = "erase_name";

/** WorldVersion is what a change of a world here compares, so that it can't undo another one. */
interface WorldVersion extends Record<string, unknown> {
  update_time?: string;
  purge_status?: string;
}

/** isRestoring says whether a restore of the world may still be running. */
export function isRestoring(world: WorldVersion): boolean {
  return (
    world.purge_status === RESTORING &&
    Date.parse(world.update_time ?? "") > Date.now() - RESTORE_MS
  );
}

const AnswerSchema = z.object({
  worlds: z.array(
    z.object({
      id: z.string(),
      deleteTime: z.string().nullable(),
      expireTime: z.string().nullable(),
    }),
  ),
});

/** Deletion says when a world was deleted, and until when it can be restored. */
interface Deletion {
  deleteTime: string | null;
  expireTime: string | null;
}

/** Asks worlds-api which of these worlds are deleted there. */
async function askDeleted(
  env: Bindings,
  userUid: string,
  worldIds: string[],
  signal: AbortSignal,
) {
  const path = `/admin/namespaces/${encodeURIComponent(userUid)}/deleted-worlds`;
  const ids = worldIds.map(encodeURIComponent).join(",");
  const res = await fetch(`${worldsApiBase(env)}${path}?worldIds=${ids}`, {
    headers: { authorization: `Bearer ${env.WORLDS_API_ADMIN_KEY}` },
    signal,
  });
  if (!res.ok) throw new Error(`worlds-api sent ${res.status}`);
  return AnswerSchema.parse(await res.json()).worlds;
}

/**
 * recordDeletion marks a world deleted here, or corrects its dates. It does
 * nothing if the world changed since `world` was read, for example because
 * someone restored it, or while a restore runs.
 */
export async function recordDeletion(
  env: Bindings,
  userUid: string,
  world: WorldVersion & { world_id: string },
  { deleteTime, expireTime }: Deletion,
): Promise<void> {
  if (isRestoring(world)) return;
  await db(env)
    .prepare(
      `UPDATE worlds SET state = 'deleted', purge_status = ?, delete_time = ?, expire_time = ?, update_time = ?
       WHERE user_uid = ? AND world_id = ? AND update_time = ? AND purge_status = ?`,
    )
    .bind(
      ERASE_NAME,
      deleteTime,
      expireTime,
      now(),
      userUid,
      world.world_id,
      world.update_time ?? "",
      world.purge_status ?? "",
    )
    .run();
}

/** StoredWorld is what we have about a world and its deletion. */
interface StoredWorld extends WorldVersion {
  world_id: string;
  state: string;
  delete_time: string | null;
  expire_time: string | null;
}

/** Which worlds of an account to check: the ones it has, those and the ones it can restore, or one. */
type Which = "listed" | "all" | { worldId: string };

/**
 * syncDeletedWorlds takes over from worlds-api which worlds of an account are
 * deleted, and their dates. A world's own token deletes it only there. Call it
 * before reading the state or the number of worlds. If worlds-api doesn't
 * answer, nothing changes: a world stays listed and keeps its place.
 */
export async function syncDeletedWorlds(
  env: Bindings,
  userUid: string,
  which: Which = "listed",
): Promise<void> {
  // What can't be restored any more does not change.
  const restorable =
    "OR (state = 'deleted' AND (expire_time IS NULL OR expire_time > ?))";
  const [condition, args] =
    which === "listed"
      ? ["state != 'deleted'", []]
      : which === "all"
        ? [`(state != 'deleted' ${restorable})`, [now()]]
        : [
            `(state != 'deleted' ${restorable}) AND world_id = ?`,
            [now(), which.worldId],
          ];
  try {
    const rows = await all<StoredWorld>(
      db(env)
        .prepare(
          `SELECT world_id, state, delete_time, expire_time, update_time, purge_status FROM worlds
           WHERE user_uid = ? AND ${condition} ORDER BY state = 'deleted', create_time DESC`,
        )
        .bind(userUid, ...args),
    );
    const known = new Map(rows.map((row) => [row.world_id, row]));
    const ids = [...known.keys()];
    const signal = AbortSignal.timeout(ASK_MS);
    for (let at = 0; at < ids.length; at += MAX_IDS) {
      const asked = ids.slice(at, at + MAX_IDS);
      for (const world of await askDeleted(env, userUid, asked, signal)) {
        const row = known.get(world.id);
        const same =
          row?.state === "deleted" &&
          row.delete_time === world.deleteTime &&
          row.expire_time === world.expireTime;
        if (row && !same) await recordDeletion(env, userUid, row, world);
      }
    }
  } catch (error) {
    console.warn("could not ask worlds-api for deleted worlds", {
      error: error instanceof Error ? error.message : "unknown",
    });
  }
}
