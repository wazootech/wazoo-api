import { getWorld } from "@wazootech/worlds-client";
import * as z from "zod/v4";
import { db } from "../lib/db";
import { callWorld } from "../lib/mcp-call";
import type { WriteDeps } from "../lib/mcp-tokens";
import { worldsAdminClient, worldsApiErrorDetail } from "../lib/worlds-client";

/** saveDescription reports a partial success after provisioning has committed. */
export async function saveDescription(
  deps: WriteDeps,
  id: string,
  description: string,
) {
  try {
    await db(deps.env)
      .prepare(
        "INSERT INTO mcp_world_descriptions(world_id,description) VALUES(?,?)",
      )
      .bind(id, description)
      .run();
    return true;
  } catch {
    return false;
  }
}

const deletion = z.object({ deletedAt: z.string(), expireAt: z.string() });

/** isGone is true only when the Worlds API reports a definite NOT_FOUND. */
async function isGone(deps: WriteDeps, id: string) {
  const check = await getWorld({
    client: worldsAdminClient(deps.env),
    path: { worldId: id },
  });
  return (
    check.response?.status === 404 &&
    worldsApiErrorDetail(check).code === "NOT_FOUND"
  );
}

/** reconciled dates a deletion whose reply was lost, with a 30-day window. */
function reconciled(at: number) {
  return {
    deletedAt: new Date(at).toISOString(),
    expireAt: new Date(at + 30 * 86400000).toISOString(),
    reconciled: true,
  };
}

async function drop(deps: WriteDeps, id: string, revision: string) {
  const attempted = Date.now();
  try {
    return deletion.parse(
      await callWorld(
        deps,
        id,
        "mcp",
        { change: { kind: "drop" }, revision },
        "data:write",
      ),
    );
  } catch (error) {
    // A lost reply is ambiguous. Never retry the destructive request or
    // bypass the revision check. Deleted worlds disappear from GET.
    if (!(await isGone(deps, id))) throw error;
    return reconciled(attempted);
  }
}

/**
 * reconcileDrop finishes an earlier deletion that never reached this database.
 * It returns null unless the caller's world is definitely gone.
 */
export async function reconcileDrop(
  deps: WriteDeps,
  id: string,
  updated: string | undefined,
) {
  if (!updated || !(await isGone(deps, id))) return null;
  const result = reconciled(Date.now());
  await markDeleted(deps, id, updated, result);
  return result;
}

/** applyDrop mirrors the data-plane deletion only for the confirmed world version. */
export async function applyDrop(
  deps: WriteDeps,
  id: string,
  revision: string,
  updated: string,
) {
  const result = await drop(deps, id, revision);
  await markDeleted(deps, id, updated, result);
  return result;
}

async function markDeleted(
  deps: WriteDeps,
  id: string,
  updated: string,
  result: z.output<typeof deletion>,
) {
  const write = await db(deps.env)
    .prepare(
      "UPDATE worlds SET state='deleted', purge_status='pending',delete_time=?,expire_time=?,update_time=? WHERE user_uid=? AND world_id=? AND state='active' AND update_time=?",
    )
    .bind(
      result.deletedAt,
      result.expireAt,
      result.deletedAt,
      deps.userUid,
      id,
      updated,
    )
    .run();
  if (write.changes !== 1)
    throw new Error("World changed. Check its current state.");
}
