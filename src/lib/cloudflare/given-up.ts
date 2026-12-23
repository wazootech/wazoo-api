import type { Bindings } from "../../env";
import { db, now } from "../db";
import { alone } from "./alone";
import { markConnected } from "./install";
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

/** How many users the hourly check helps at once. */
const BATCH = 20;

const isInUse = ({ state }: UpstreamConnection) =>
  state === "active" || state === "blocked";

const warn = (what: string, error: unknown) =>
  console.error(what, {
    message: error instanceof Error ? error.message : "unknown",
  });

/** Lets worlds-api forget the names. When it fails, the next activation repeats them. */
async function confirm(
  worlds: WorldsConnections,
  address: string | null | undefined,
  own: UpstreamConnection,
): Promise<void> {
  const { removedWorldIds = [] } = own;
  if (!address || removedWorldIds.length === 0) return;
  try {
    await worlds.activate(own.id, address, { removedWorldIds });
  } catch (error) {
    warn("could not confirm the given-up worlds", error);
  }
}

/**
 * removeGivenUp removes our rows of the worlds that worlds-api names as given up,
 * and no others. It returns what to record, and never throws: the hourly check
 * tries again.
 */
export async function removeGivenUp(
  env: Bindings,
  userUid: string,
  worlds: WorldsConnections,
  stored: StoredConnection,
): Promise<Partial<ConnectionRow>> {
  const { row, resources } = stored;
  try {
    const { connections } = await worlds.list();
    const deletions = connections
      .flatMap(({ removedWorldIds = [] }) => removedWorldIds)
      .map((worldId) => ({
        sql: "DELETE FROM worlds WHERE user_uid = ? AND world_id = ?",
        args: [userUid, worldId],
      }));
    if (deletions.length > 0) await db(env).batch(deletions);
    const own = connections.find(({ id }) => id === resources?.connection_id);
    if (own && isInUse(own)) {
      await confirm(worlds, resources?.address, own);
      return { ...markConnected(stored, row.account_id), problem: null };
    }
    // Nothing was given up, so the database is still lost.
    const lost = own?.state === "prepared" && deletions.length === 0;
    return { problem: lost ? "CLOUDFLARE_DATABASE_LOST" : null };
  } catch (error) {
    warn("lost worlds may still be listed", error);
    return { problem: UNFINISHED };
  }
}

/** finishGivenUp repeats what failed after users started empty. It runs hourly. */
export async function finishGivenUp(env: Bindings): Promise<void> {
  let users: { user_uid: string }[];
  try {
    const { results } = await db(env)
      .prepare(
        `SELECT user_uid FROM cloudflare_connections WHERE problem = ?
         AND (setup_expire_time IS NULL OR setup_expire_time <= ?)
         ORDER BY RANDOM() LIMIT ${BATCH}`,
      )
      .bind(UNFINISHED, now())
      .all<{ user_uid: string }>();
    users = results;
  } catch (error) {
    if (!isTableMissing(error)) warn("could not look for lost worlds", error);
    return;
  }
  for (const { user_uid: userUid } of users) {
    try {
      const stored = await readConnection(env, userUid);
      if (!stored || !isUnfinished(stored.row)) continue;
      await alone(env, userUid, stored, (worlds) =>
        removeGivenUp(env, userUid, worlds, stored),
      );
    } catch (error) {
      // For example, a setup that started in the meantime. The next hour tries again.
      warn("could not finish starting empty", error);
    }
  }
}
