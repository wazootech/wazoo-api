import { getWorld } from "@wazootech/worlds-client";
import * as z from "zod/v4";
import { db } from "../lib/db";
import { callWorld } from "../lib/mcp-call";
import type { WriteDeps } from "../lib/mcp-tokens";
import type { WorldRow } from "./worlds/shared";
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
 * previewWorld asks the Worlds API for a preview. If a world to delete is
 * definitely gone, it finishes that earlier deletion here instead.
 */
export async function previewWorld(
  deps: WriteDeps,
  row: WorldRow,
  change: { kind: string },
) {
  const id = row.world_id;
  try {
    return { response: await callWorld(deps, id, "mcp", { change }) };
  } catch (error) {
    if (change.kind !== "drop" || !row.update_time || !(await isGone(deps, id)))
      throw error;
    const deleted = reconciled(Date.now());
    await markDeleted(deps, id, row.update_time, deleted);
    const message =
      "This world was already deleted. No confirmation is needed.";
    return {
      finished: { worldId: id, name: row.display_name, ...deleted, message },
    };
  }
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
