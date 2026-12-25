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

const LOST = "CLOUDFLARE_DATABASE_LOST";

const warn = (what: string, error: unknown) =>
  console.error(what, {
    message: error instanceof Error ? error.message : "unknown",
  });

/**
 * Removes our rows of the worlds that worlds-api names, and returns the names that
 * are still there. The statement itself allows only worlds of this user, in their
 * own Cloudflare, whose database we know and none of their connections still uses.
 */
async function removeRows(
  env: Bindings,
  userUid: string,
  connections: UpstreamConnection[],
): Promise<Set<string>> {
  const named = connections.flatMap(
    ({ removedWorldIds = [] }) => removedWorldIds,
  );
  if (named.length === 0) return new Set();
  const names = JSON.stringify(named);
  const inUse = connections.flatMap(({ storageId }) => storageId || []);
  // Without any ID, we can't tell what is in use. A world without one never matches.
  if (inUse.length > 0) {
    await db(env)
      .prepare(
        `DELETE FROM worlds WHERE user_uid = ? AND storage_location = 'CLOUDFLARE'
         AND world_id IN (SELECT value FROM json_each(?))
         AND storage_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .bind(userUid, names, JSON.stringify(inUse))
      .run();
  }
  const { results } = await db(env)
    .prepare(
      "SELECT world_id FROM worlds WHERE world_id IN (SELECT value FROM json_each(?))",
    )
    .bind(names)
    .all<{ world_id: string }>();
  const count = results.length;
  if (count > 0) console.error("kept worlds named as given up", { count });
  return new Set(results.map(({ world_id }) => world_id));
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
    const left = await removeRows(env, userUid, connections);
    const own = connections.find(({ id }) => id === resources?.connection_id);
    const named = own?.removedWorldIds ?? [];
    if (own?.state !== "active" && own?.state !== "blocked") {
      const lost = own?.state === "prepared" && named.length === 0;
      return { problem: lost ? LOST : null };
    }
    const { check } = (await worlds.get(own.id)).connection;
    if (check && !check.ok && check.code === "DATABASE_LOST") {
      return { problem: LOST };
    }
    const removedWorldIds = named.filter((name) => !left.has(name));
    if (removedWorldIds.length > 0 && resources?.address) {
      // When it fails, the next activation names them again.
      await worlds
        .activate(own.id, resources.address, { removedWorldIds })
        .catch((error) => warn("could not confirm the lost worlds", error));
    }
    await setup.forgetLost();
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
