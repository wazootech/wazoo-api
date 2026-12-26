import type { Chosen } from "./databases";
import { ConnectError } from "./errors";
import type { RunningSetup } from "./running-setup";
import { isUnavailable, type WorldsConnections } from "./worlds-api";
import type { Prepared, UpstreamConnection, Uploaded } from "./worlds-types";

/**
 * ACTIVATION is how long we wait for a new Worker to answer. Each pause is longer
 * than the one before, because all users share one rate limit in worlds-api.
 */
export const ACTIVATION = {
  waitMs: 60_000,
  keyWaitMs: 8_000,
  retryMs: 3_000,
  maxRetryMs: 12_000,
};

/** Right after an upload, the address can be dead or still run the old version. */
const WHILE_STARTING = new Set([
  "CLOUDFLARE_WORKER_UNREACHABLE",
  "CLOUDFLARE_WORKER_REFUSED",
]);

/** isStarting says whether a new Worker may only need more time. */
export const isStarting = (error: unknown): boolean =>
  error instanceof ConnectError && WHILE_STARTING.has(error.code);

/** isUploaded says whether the Worker that answered is the one we uploaded. */
const isUploaded = (
  { version, vectors }: UpstreamConnection,
  uploaded: Uploaded,
): boolean => version === uploaded.version && vectors === uploaded.vectors;

/** Target is the Worker to use. */
export type Target = {
  connectionId: string;
  address: string;
  /** Old Workers that Cloudflare confirmed as deleted, or no longer has. */
  deletedWorkers?: string[];
  database: Chosen;
  uploaded: Uploaded;
};

/** Wait is how long to wait, and what to do once if the old Worker answers. */
export type Wait = { waitMs: number; onOld?: () => Promise<void> };

/** Activated is the connection in use, and whether its old Worker still answers. */
export type Activated = { connection: UpstreamConnection; isOld: boolean };

/**
 * activate lets worlds-api check the Worker and start using it. After an update,
 * the version from before can still answer. It works, but worlds-api would keep its
 * version and search setting, so we ask again until the uploaded one answers.
 */
export async function activate(
  worlds: WorldsConnections,
  setup: RunningSetup,
  { connectionId, address, deletedWorkers, database, uploaded }: Target,
  { waitMs, onOld }: Wait,
): Promise<Activated> {
  const end = Date.now() + waitMs;
  let old: Activated | undefined;
  let isFinal = false;
  for (let pause = ACTIVATION.retryMs; ; pause *= 1.5) {
    const isLast = () => isFinal || Date.now() >= end;
    await setup.requireCurrent();
    try {
      const done = { deletedWorkers };
      const answer = await worlds.activate(connectionId, address, done);
      const isOld = !isUploaded(answer.connection, uploaded);
      if (!isOld || isLast()) return { ...answer, isOld };
      if (!old) await onOld?.();
      old = { ...answer, isOld };
    } catch (cause) {
      // The old Worker works, so only the wait for the new one failed.
      if (old && isUnavailable(cause)) return old;
      // We just saw the worlds' database. So the version from before answered,
      // which still has the empty one.
      const early =
        database.holdsStorage &&
        cause instanceof ConnectError &&
        cause.code === "CLOUDFLARE_DATABASE_LOST";
      const error = early
        ? new ConnectError("CLOUDFLARE_WORKER_UNREACHABLE")
        : cause;
      if (!isStarting(error) || isLast()) throw error;
    }
    pause = Math.min(pause, ACTIVATION.maxRetryMs);
    const left = end - Date.now();
    // The last request starts when the time is over, and not a pause earlier.
    isFinal = left <= pause;
    await new Promise((done) => setTimeout(done, Math.min(pause, left)));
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
