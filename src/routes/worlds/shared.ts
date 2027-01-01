import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../../env";
import { db, first, type UserRef } from "../../lib/db";
import { syncDeletedWorlds } from "../../lib/deleted-worlds";
import { resolveUser, respond } from "../../lib/http";
import { storageLocationOf } from "../../lib/storage-location";

export interface WorldRow extends Record<string, unknown> {
  user_uid: string;
  world_id: string;
  display_name: string;
  region: string;
  storage_location?: string | null;
  state: string;
  suspended_by_platform?: number;
  create_time?: string;
  update_time?: string;
  delete_time?: string | null;
  expire_time?: string | null;
  purge_status?: string;
}

export function worldResource(row: WorldRow) {
  const restorable =
    row.state === "deleted" &&
    (!row.expire_time || new Date(row.expire_time).getTime() > Date.now());
  return {
    id: row.world_id,
    displayName: row.display_name,
    region: row.region,
    state: row.state.toUpperCase(),
    restorable,
    backend: "worlds-api",
    storageLocation: storageLocationOf(row.storage_location),
    createTime: row.create_time,
    updateTime: row.update_time,
    deleteTime: row.delete_time ?? undefined,
    expireTime: row.expire_time ?? undefined,
  };
}

export async function currentUser(
  c: Context<AppEnv>,
  ownerEmail?: string,
  email?: string,
): Promise<UserRef> {
  return resolveUser(c, ownerEmail ?? email ?? undefined);
}

export async function worldForUser(
  c: Context<AppEnv>,
  userUid: string,
  worldId: string,
) {
  return first<WorldRow>(
    db(c.env)
      .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
      .bind(userUid, worldId),
  );
}

/** syncedWorldForUser is worldForUser, after checking whether the world was deleted with its own token. */
export async function syncedWorldForUser(
  c: Context<AppEnv>,
  userUid: string,
  worldId: string,
) {
  await syncDeletedWorlds(c.env, userUid, { worldId });
  return worldForUser(c, userUid, worldId);
}

/** worldBusy refuses a request because another one restores or changes the world. */
export const worldBusy = () =>
  new HTTPException(409, {
    message:
      "Another request is restoring or changing this World. Try again in a few minutes.",
    cause: "WORLD_BUSY",
  });

export function notFound(c: Context<AppEnv>) {
  return respond(
    c,
    { error: { code: "NOT_FOUND", message: "Not found" } },
    404,
  );
}
