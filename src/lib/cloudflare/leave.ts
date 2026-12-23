import type { Bindings } from "../../env";
import { now } from "../db";
import { alone } from "./alone";
import { ConnectError } from "./errors";
import { removeGivenUp } from "./given-up";
import { markConnected } from "./install";
import { UNFINISHED, isUnfinished, readConnection } from "./store";
import { isGone } from "./worlds-api";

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
    const { row } = stored;
    return {
      problem: isUnfinished(row) ? UNFINISHED : null,
      disconnect_time: row.disconnect_time ?? now(),
    };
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
  await alone(env, userUid, stored, async (worlds, setup) => {
    const { connection } = await worlds.activate(id, address);
    const { removedWorldIds = [] } = connection;
    const connected = markConnected(stored, stored.row.account_id);
    if (!isUnfinished(stored.row) && removedWorldIds.length === 0) {
      return connected;
    }
    const running = { worlds, setup, stored };
    const rest = await removeGivenUp(env, userUid, running);
    return { ...connected, ...rest };
  });
}

/**
 * startEmpty gives up the worlds of a deleted database, which the user confirmed.
 * It can be repeated. When the end fails, the hourly check finishes it.
 */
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
  const { problem } = stored.row;
  const before = stored.resources?.start_empty_time ?? null;
  await alone(env, userUid, stored, async (worlds, setup) => {
    // First, so that the hourly check finds it whatever fails from here on.
    // A repeat keeps the first time: what was made since then was not given up.
    // Unless the next database is lost too: then the user gives up those as well.
    const check = before && (await worlds.get(id)).connection.check;
    const lostAgain = check && !check.ok && check.code === "DATABASE_LOST";
    await setup.saveStartEmpty(id, before && !lostAgain ? before : now());
    await setup.save({ problem: UNFINISHED });
    try {
      await worlds.startEmpty(id, address, lostWorlds);
    } catch (error) {
      // Without a clear answer, worlds-api may have done it.
      const refused =
        error instanceof ConnectError && error.code !== "WORLDS_UNAVAILABLE";
      if (refused) {
        await setup.saveStartEmpty(id, before);
        await setup.save({ problem });
      }
      throw error;
    }
    const connected = markConnected(stored, stored.row.account_id);
    const running = { worlds, setup, stored };
    const rest = await removeGivenUp(env, userUid, running);
    return { ...connected, ...rest };
  });
}
