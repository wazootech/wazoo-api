import type { Chosen } from "./databases";
import { ConnectError } from "./errors";
import type { RunningSetup } from "./running-setup";
import type { WorldsConnections } from "./worlds-api";
import type { Prepared, UpstreamConnection } from "./worlds-types";

/** ACTIVATION is how long we wait for a new Worker to answer. */
export const ACTIVATION = { waitMs: 60_000, keyWaitMs: 8_000, retryMs: 3_000 };

/** Right after an upload, the address can be dead or still run the old version. */
const WHILE_STARTING = new Set([
  "CLOUDFLARE_WORKER_UNREACHABLE",
  "CLOUDFLARE_WORKER_REFUSED",
]);

/** isStarting says whether a new Worker may only need more time. */
export const isStarting = (error: unknown): boolean =>
  error instanceof ConnectError && WHILE_STARTING.has(error.code);

/** Target is the Worker to use. */
export type Target = {
  connectionId: string;
  address: string;
  /** Old Workers that Cloudflare confirmed as deleted, or no longer has. */
  deletedWorkers?: string[];
  database: Chosen;
};

/** activate lets worlds-api check the Worker and start using it. */
export async function activate(
  worlds: WorldsConnections,
  setup: RunningSetup,
  { connectionId, address, deletedWorkers, database }: Target,
  waitMs: number,
): Promise<UpstreamConnection> {
  const end = Date.now() + waitMs;
  for (;;) {
    await setup.requireCurrent();
    try {
      return (await worlds.activate(connectionId, address, { deletedWorkers }))
        .connection;
    } catch (cause) {
      // We just saw the worlds' database. So the version from before answered,
      // which still has the empty one.
      const early =
        database.holdsStorage &&
        cause instanceof ConnectError &&
        cause.code === "CLOUDFLARE_DATABASE_LOST";
      const error = early
        ? new ConnectError("CLOUDFLARE_WORKER_UNREACHABLE")
        : cause;
      if (!isStarting(error) || Date.now() + ACTIVATION.retryMs > end)
        throw error;
      await new Promise((done) => setTimeout(done, ACTIVATION.retryMs));
    }
  }
}

/** prepare records the connection in worlds-api, for the chosen account. */
export async function prepare(
  worlds: WorldsConnections,
  setup: RunningSetup,
  accountId: string,
  replaceKey: boolean,
): Promise<Prepared> {
  await setup.requireCurrent();
  try {
    return await worlds.prepare(accountId, replaceKey);
  } catch (error) {
    const blocked =
      error instanceof ConnectError &&
      error.code === "CLOUDFLARE_DISCONNECT_FIRST";
    if (!blocked) throw error;
    // One that never worked has no worlds, so another account may replace it.
    const { connections } = await worlds.list();
    if (
      connections.some(
        ({ state }) => state !== "prepared" && state !== "disconnected",
      )
    )
      throw error;
    for (const { id, state } of connections) {
      if (state === "prepared") await worlds.remove(id);
    }
    await setup.requireCurrent();
    return worlds.prepare(accountId, replaceKey);
  }
}
