import type { Bindings } from "../../env";
import { db, now } from "../db";
import { ConnectError } from "./errors";
import { markConnected } from "./install";
import { startSetup } from "./running-setup";
import {
  readConnection,
  type ConnectionRow,
  type StoredConnection,
} from "./store";
import {
  isGone,
  worldsConnections,
  type Pending,
  type WorldsConnections,
} from "./worlds-api";

/** Does `work` while no setup can run, and ends in the state it returns. */
async function alone(
  env: Bindings,
  userUid: string,
  { row }: StoredConnection,
  work: (worlds: WorldsConnections) => Promise<Partial<ConnectionRow>>,
): Promise<void> {
  const account = { id: row.account_id, name: row.account_name };
  const pending: Pending = { changes: 0 };
  const setup = await startSetup(env, userUid, account, pending);
  let result: Partial<ConnectionRow> = {};
  try {
    result = await work(worldsConnections(env, userUid, pending));
  } finally {
    await setup.end(result);
  }
}

/**
 * disconnect deletes our key, and nothing in the user's account. It returns
 * false when there was nothing to disconnect.
 */
export async function disconnect(
  env: Bindings,
  userUid: string,
): Promise<boolean> {
  const stored = await readConnection(env, userUid);
  if (!stored) return false;
  let removed = 0;
  await alone(env, userUid, stored, async (worlds) => {
    // Also one that an interrupted setup prepared and we didn't record.
    const { connections } = await worlds.list();
    for (const { id, state } of connections) {
      if (state === "disconnected") continue;
      await worlds.remove(id).catch((error: unknown) => {
        if (!isGone(error)) throw error;
      });
      removed++;
    }
    const since = stored.row.disconnect_time;
    return { problem: null, disconnect_time: since ?? now() };
  });
  return removed > 0;
}

/** recheck uses the newest Worker again, without a sign-in at Cloudflare. */
export async function recheck(env: Bindings, userUid: string): Promise<void> {
  const stored = await readConnection(env, userUid);
  const { connection_id: id, address } = stored?.resources ?? {};
  if (!stored || !id || !address || stored.row.disconnect_time) {
    throw new ConnectError("CLOUDFLARE_SIGN_IN_NEEDED");
  }
  await alone(env, userUid, stored, async (worlds) => {
    await worlds.activate(id, address);
    return markConnected(stored, stored.row.account_id);
  });
}

/** startEmpty gives up the worlds of a deleted database, which the user confirmed. */
export async function startEmpty(
  env: Bindings,
  userUid: string,
  lostWorlds: number,
): Promise<void> {
  const stored = await readConnection(env, userUid);
  const { connection_id: id, address } = stored?.resources ?? {};
  if (!stored || !id || !address) {
    throw new ConnectError("CLOUDFLARE_DATABASE_NOT_LOST");
  }
  await alone(env, userUid, stored, async (worlds) => {
    const { removedWorldIds } = await worlds.startEmpty(
      id,
      address,
      lostWorlds,
    );
    const deletions = removedWorldIds.map((worldId) => ({
      sql: "DELETE FROM worlds WHERE user_uid = ? AND world_id = ?",
      args: [userUid, worldId],
    }));
    try {
      if (deletions.length > 0) await db(env).batch(deletions);
    } catch (error) {
      // worlds-api won't name them again, so a person needs this list.
      console.error("lost worlds are still listed", { removedWorldIds });
      throw error;
    }
    return markConnected(stored, stored.row.account_id);
  });
}
