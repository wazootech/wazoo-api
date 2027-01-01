import { getWorld } from "@wazootech/worlds-client";
import * as z from "zod/v4";
import { db, now } from "../lib/db";
import { ERASE_NAME, syncDeletedWorlds } from "../lib/deleted-worlds";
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

// The Worlds API does not report when a deleted world was deleted, so a
// recovered deletion has no dates. Undelete still enforces the real deadline.
const recovered = {
  reconciled: true,
  note: "The 30-day restore window started when the world was deleted. That date is not available here.",
};

async function drop(deps: WriteDeps, id: string, revision: string) {
  try {
    const dates = deletion.parse(
      await callWorld(
        deps,
        id,
        "mcp",
        { change: { kind: "drop" }, revision },
        "data:write",
      ),
    );
    return { dates, result: dates };
  } catch (error) {
    // A lost reply is ambiguous. Never retry the destructive request or
    // bypass the revision check. Deleted worlds disappear from GET.
    if (!(await isGone(deps, id))) throw error;
    return { result: recovered };
  }
}

/**
 * finishDrop records an earlier deletion that never reached this database.
 * It returns null unless the caller's world is definitely gone.
 */
export async function finishDrop(deps: WriteDeps, row: WorldRow) {
  const id = row.world_id;
  if (!row.update_time || !(await isGone(deps, id))) return null;
  await markDeleted(deps, id, row.update_time);
  return {
    worldId: id,
    name: row.display_name,
    ...recovered,
    message: "This world was already deleted. No confirmation is needed.",
  };
}

/** applyDrop mirrors the data-plane deletion only for the confirmed world version. */
export async function applyDrop(
  deps: WriteDeps,
  id: string,
  revision: string,
  updated: string,
) {
  const { dates, result } = await drop(deps, id, revision);
  await markDeleted(deps, id, updated, dates);
  return result;
}

async function markDeleted(
  deps: WriteDeps,
  id: string,
  updated: string,
  dates?: z.output<typeof deletion>,
) {
  const write = await db(deps.env)
    .prepare(
      "UPDATE worlds SET state='deleted', purge_status=?,delete_time=?,expire_time=?,update_time=? WHERE user_uid=? AND world_id=? AND state='active' AND update_time=?",
    )
    .bind(
      ERASE_NAME,
      dates?.deletedAt ?? null,
      dates?.expireAt ?? null,
      dates?.deletedAt ?? now(),
      deps.userUid,
      id,
      updated,
    )
    .run();
  if (write.changes !== 1)
    throw new Error("World changed. Check its current state.");
  // A recovered deletion has no dates yet, and its name is erased by them.
  if (!dates) await syncDeletedWorlds(deps.env, deps.userUid, { worldId: id });
}
