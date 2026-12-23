import type { Bindings } from "../../env";
import { db, now } from "../db";
import { alone } from "./alone";
import { markConnected } from "./install";
import type { RunningSetup } from "./running-setup";
import { isTableMissing } from "./sign-ins";
import {
  UNFINISHED,
  isUnfinished,
  readConnection,
  type ConnectionRow,
  type StoredConnection,
} from "./store";
import type { WorldsConnections } from "./worlds-api";
import type { UpstreamConnection } from "./worlds-types";

/** How many users the hourly check helps at once, and how long that may take. */
export const CATCH_UP = { users: 20, maxMs: 60_000 };

/** What runs now, while no other setup can. */
type Running = {
  worlds: WorldsConnections;
  setup: RunningSetup;
  stored: StoredConnection;
};

const warn = (what: string, error: unknown): false => {
  const message = error instanceof Error ? error.message : "unknown";
  console.error(what, { message });
  return false;
};

/**
 * Removes our rows of the named worlds, and returns the names that are gone. The
 * statement itself allows only worlds in this user's own Cloudflare, made before
 * the user confirmed to give up this connection's worlds. Whatever else
 * worlds-api names stays, and is not confirmed.
 */
async function removeRows(
  env: Bindings,
  userUid: string,
  { id, removedWorldIds = [] }: UpstreamConnection,
): Promise<string[]> {
  if (removedWorldIds.length === 0) return [];
  const names = JSON.stringify(removedWorldIds);
  await db(env)
    .prepare(
      `DELETE FROM worlds WHERE user_uid = ? AND storage_location = 'CLOUDFLARE'
       AND world_id IN (SELECT value FROM json_each(?))
       AND create_time <= (SELECT start_empty_time FROM cloudflare_resources
                           WHERE user_uid = ? AND connection_id = ?)`,
    )
    .bind(userUid, names, userUid, id)
    .run();
  const { results } = await db(env)
    .prepare(
      "SELECT world_id FROM worlds WHERE world_id IN (SELECT value FROM json_each(?))",
    )
    .bind(names)
    .all<{ world_id: string }>();
  if (results.length > 0) {
    console.error("worlds-api named worlds that were not given up", {
      count: results.length,
    });
  }
  const left = new Set(results.map(({ world_id }) => world_id));
  return removedWorldIds.filter((name) => !left.has(name));
}

/**
 * removeGivenUp removes our rows of the worlds that the user gave up, and lets
 * worlds-api forget them. It returns what to record, and never throws: the
 * hourly check tries again.
 */
export async function removeGivenUp(
  env: Bindings,
  userUid: string,
  { worlds, setup, stored }: Running,
): Promise<Partial<ConnectionRow>> {
  const { row, resources } = stored;
  try {
    const { connections } = await worlds.list();
    await setup.requireCurrent();
    const own = connections.find(({ id }) => id === resources?.connection_id);
    // Also the ones of an account that the user has left since then.
    for (const one of connections) {
      if (one !== own) await removeRows(env, userUid, one);
    }
    if (!own) return { problem: null };
    const removedWorldIds = await removeRows(env, userUid, own);
    const inUse = own.state === "active" || own.state === "blocked";
    let over = removedWorldIds.length === 0;
    if (!over && inUse && resources?.address) {
      // When it fails, the next activation names them again.
      over = await worlds
        .activate(own.id, resources.address, { removedWorldIds })
        .then(() => true)
        .catch((error) => warn("could not confirm the lost worlds", error));
    }
    // Confirmed, or it never happened: from now on, nothing may be removed.
    if (over) await setup.saveStartEmpty(own.id, null);
    if (!inUse) {
      const lost = own.state === "prepared" && !own.removedWorldIds?.length;
      return { problem: lost ? "CLOUDFLARE_DATABASE_LOST" : null };
    }
    return { ...markConnected(stored, row.account_id), problem: null };
  } catch (error) {
    warn("lost worlds may still be listed", error);
    return { problem: UNFINISHED };
  }
}

/** finishGivenUp repeats what failed after users started empty. It runs hourly. */
export async function finishGivenUp(env: Bindings): Promise<void> {
  const deadline = AbortSignal.timeout(CATCH_UP.maxMs);
  let users: { user_uid: string }[];
  try {
    const { results } = await db(env)
      .prepare(
        `SELECT user_uid FROM cloudflare_connections WHERE problem = ?
         AND (setup_expire_time IS NULL OR setup_expire_time <= ?)
         ORDER BY RANDOM() LIMIT ${CATCH_UP.users}`,
      )
      .bind(UNFINISHED, now())
      .all<{ user_uid: string }>();
    users = results;
  } catch (error) {
    if (!isTableMissing(error)) warn("could not look for lost worlds", error);
    return;
  }
  for (const { user_uid: userUid } of users) {
    if (deadline.aborted) return;
    try {
      const stored = await readConnection(env, userUid);
      if (!stored || !isUnfinished(stored.row)) continue;
      const finish = (worlds: WorldsConnections, setup: RunningSetup) =>
        removeGivenUp(env, userUid, { worlds, setup, stored });
      await alone(env, userUid, stored, finish, deadline);
    } catch (error) {
      // For example, a setup that started in the meantime. The next hour tries again.
      warn("could not finish starting empty", error);
    }
  }
}
