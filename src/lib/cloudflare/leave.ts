import type { Bindings } from "../../env";
import { now } from "../db";
import { alone } from "./alone";
import { ConnectError, type ConnectErrorCode } from "./errors";
import { removeGivenUp } from "./given-up";
import { markConnected } from "./install";
import {
  UNFINISHED,
  UPDATING,
  isUnfinished,
  lostIn,
  readConnection,
  type StoredConnection,
} from "./store";
import { PLAN_LIMITS } from "./plan-limits";
import { isGone, type WorldsConnections } from "./worlds-api";
import type { UpstreamConnection } from "./worlds-types";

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

/** whySilent looks closer when no Worker answered: its database may be gone. */
async function whySilent(
  error: unknown,
  worlds: WorldsConnections,
  id: string,
): Promise<unknown> {
  const silent =
    error instanceof ConnectError &&
    error.code === "CLOUDFLARE_WORKER_UNREACHABLE";
  if (!silent) return error;
  const found = await worlds.get(id).catch(() => null);
  const check = found?.connection.check;
  return check && !check.ok && check.code === "DATABASE_UNREACHABLE"
    ? new ConnectError("CLOUDFLARE_DATABASE_UNREACHABLE")
    : error;
}

/**
 * isStillOld says whether the Worker from before an update still answers. We don't
 * record what we uploaded, so it goes by the newest version and by the index. After
 * a sign-in that left out an existing index, only the next sign-in ends the notice.
 */
const isStillOld = (
  { resources }: StoredConnection,
  { version, latestVersion, vectors }: UpstreamConnection,
): boolean =>
  version !== latestVersion || vectors !== (resources?.has_index === 1);

/** recheck uses the newest Worker again, without a sign-in at Cloudflare. */
export async function recheck(env: Bindings, userUid: string): Promise<void> {
  const stored = await readConnection(env, userUid);
  const { connection_id: id, address } = stored?.resources ?? {};
  if (!stored || !id || !address || stored.row.disconnect_time) {
    throw new ConnectError("CLOUDFLARE_SIGN_IN_NEEDED");
  }
  await alone(env, userUid, stored, async (worlds, setup) => {
    const { connection } = await worlds
      .activate(id, address)
      .catch(async (error: unknown) => {
        throw await whySilent(error, worlds, id);
      });
    const { removedWorldIds = [] } = connection;
    const connected = markConnected(stored, stored.row.account_id);
    if (stored.row.problem === UPDATING && isStillOld(stored, connection)) {
      connected.problem = UPDATING;
    }
    if (!isUnfinished(stored.row) && removedWorldIds.length === 0) {
      return connected;
    }
    const running = { worlds, setup, stored };
    const rest = await removeGivenUp(env, userUid, running);
    return { ...connected, ...rest };
  });
}

/** The answers to "start empty" after which surely nothing was given up. */
const NOTHING_DONE = new Set<ConnectErrorCode>([
  "CLOUDFLARE_DATABASE_NOT_LOST",
  "CLOUDFLARE_LOST_WORLDS_CHANGED",
  "CLOUDFLARE_SIGN_IN_NEEDED",
  "CLOUDFLARE_NOT_AVAILABLE",
]);

/** How long a look for the lost database counts. Only a sign-in lets us look. */
export const LOOK_MS = 15 * 60 * 1000;

/**
 * Refuses when in doubt whether the database is really gone. Only a sign-in can
 * see that. So the last one must have looked, and not have stopped at a copy. And
 * the Worker must use the recorded database, or the new worlds would be in another
 * one than we think. A deleted database can come back at any time, so that look must
 * also be recent, and must not have found it. worlds-api itself asks an emptied one.
 */
function requireLook({ resources }: StoredConnection): void {
  if (!resources) return;
  const { database_look_time: looked, database_id: used } = resources;
  const lost = lostIn(resources);
  const since = new Date(Date.now() - LOOK_MS).toISOString();
  const mayBeGone = !lost || (!!looked && looked > since && lost.id !== used);
  if (!looked || resources.worker_database_id !== used || !mayBeGone) {
    throw new ConnectError("CLOUDFLARE_LOOK_NEEDED");
  }
}

/** nothingDone says whether "start empty" surely gave up nothing before it failed. */
async function nothingDone(
  error: unknown,
  worlds: WorldsConnections,
  id: string,
): Promise<boolean> {
  if (!(error instanceof ConnectError)) return false;
  if (NOTHING_DONE.has(error.code)) return true;
  if (!(error.code in PLAN_LIMITS)) return false;
  // A limit can come before or after it. Given-up worlds are named until we confirm them.
  const list = await worlds.list().catch(() => null);
  const own = list?.connections.find((one) => one.id === id);
  return own?.removedWorldIds?.length === 0;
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
  await alone(env, userUid, stored, async (worlds, setup) => {
    // Read again: a sign-in may have found the database until now.
    const latest = await readConnection(env, userUid);
    if (latest) requireLook(latest);
    // First, so that the hourly check finds it whatever fails from here on.
    await setup.save({ problem: UNFINISHED });
    try {
      await worlds.startEmpty(id, address, lostWorlds);
    } catch (error) {
      // After any other answer, worlds-api may have done it. The earlier problem
      // also says that the database is lost, which no check can see in a limit.
      if (await nothingDone(error, worlds, id)) {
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
