import { now } from "../db";
import type { Access } from "./access";
import { ACTIVATION, activate, isStarting, prepare } from "./activate";
import type { Target } from "./activate";
import type { CloudflareAccount } from "./errors";
import { ensureDatabase } from "./databases";
import { ensureIndex, type Place } from "./resources";
import type { RunningSetup } from "./running-setup";
import {
  UPDATING,
  isUnfinished,
  type ConnectionRow,
  type ResourcesRow,
  type StoredConnection,
} from "./store";
import {
  removeOldWorkers,
  requireOwnWorker,
  uploadWorker,
  workerAddress,
} from "./worker";
import type { WorldsConnections } from "./worlds-api";

/** Installation is what an installation needs, apart from the user's access. */
export type Installation = {
  worlds: WorldsConnections;
  setup: RunningSetup;
  stored: StoredConnection;
  account: CloudflareAccount;
  replaceKey: boolean;
};

const NOTHING_YET = {
  database_id: null,
  database_name: null,
  lost_database: null,
  unused_databases: "[]",
  database_look_time: null,
  worker_database_id: null,
  has_index: 0,
  worker_names: "[]",
  address: null,
};

/** markConnected records that the connection works. */
export function markConnected(
  { row }: StoredConnection,
  accountId: string,
): Pick<ConnectionRow, "problem" | "connect_time" | "disconnect_time"> {
  const since =
    row.account_id === accountId && !row.disconnect_time && row.connect_time;
  return {
    // The hourly check still needs this one.
    problem: isUnfinished(row) ? row.problem : null,
    connect_time: since || now(),
    disconnect_time: null,
  };
}

/**
 * install creates what is missing in the user's account and uploads the Worker.
 * It can be repeated at any point: each step finds what an earlier try made.
 */
export async function install(
  { api, mayCreateIndex }: Access,
  { worlds, setup, stored, account, replaceKey }: Installation,
): Promise<Target> {
  const prepared = await prepare(worlds, setup, account.id, replaceKey);
  const { name, workerName, connection } = prepared;
  const connectionId = connection.id;
  const { row, resources, earlier } = stored;
  const known = [resources, ...earlier].find(
    (one) =>
      one?.account_id === account.id && one.connection_id === connectionId,
  );
  let mine: ResourcesRow = {
    ...(known ?? NOTHING_YET),
    account_id: account.id,
    account_name: account.name,
    connection_id: connectionId,
    resource_name: name,
  };
  const record = async (values: Partial<ResourcesRow>) => {
    mine = { ...mine, ...values };
    await setup.saveResources(mine);
  };
  // "Start empty" waits until this sign-in has looked for the database.
  await record({ database_look_time: null });
  await setup.save({
    account_id: account.id,
    account_name: account.name,
    // From here on, a setup that is cut off may have changed the Worker.
    ...(row.problem === UPDATING && { problem: null }),
    ...(row.account_id !== account.id && {
      connect_time: null,
      disconnect_time: null,
    }),
  });

  const place: Place = {
    api,
    accountId: account.id,
    name,
    workerName,
    connectionId,
    storageId: connection.storageId,
  };
  const address = await workerAddress(place);
  await requireOwnWorker(place);
  const database = await ensureDatabase(place, mine, record);
  if (mayCreateIndex) {
    await ensureIndex(place, () => record({ has_index: 1 }));
  }
  const before = JSON.parse(mine.worker_names) as string[];
  const workers = [...new Set([...before, workerName])];
  await record({ worker_names: JSON.stringify(workers), address });
  // If the answer gets lost, we don't know which database the Worker uses.
  if (mine.worker_database_id !== database.id) {
    await record({ worker_database_id: null });
  }
  await uploadWorker(place, prepared, database.id, mayCreateIndex);
  await record({
    worker_database_id: database.id,
    // The Worker uses it now, so there is no other one that could be lost.
    ...(database.emptied && { lost_database: null }),
  });

  // Nothing uses these any more, for example after a disconnect. So they needn't
  // wait for the new Worker, whose address can take longer than this access lasts.
  const unused = connection.oldWorkers ?? [];
  const removed = await removeOldWorkers(place, unused, workers);
  await record({ worker_names: JSON.stringify(removed.left) });
  const deletedWorkers = removed.gone;
  const target = {
    connectionId,
    address,
    database,
    uploaded: { version: prepared.worker.version, vectors: mayCreateIndex },
    ...(deletedWorkers.length > 0 && { deletedWorkers }),
  };
  if (removed.left.length === 1) return target;
  // A key that was just replaced is still in use, until the new Worker answers.
  // Only this access can delete its Worker.
  try {
    const wait = { waitMs: ACTIVATION.keyWaitMs };
    const { connection } = await activate(worlds, setup, target, wait);
    await setup.save(markConnected(stored, account.id));
    const named = connection.oldWorkers ?? [];
    const { gone, left } = await removeOldWorkers(place, named, removed.left);
    await record({ worker_names: JSON.stringify(left) });
    // The caller activates once more, which tells worlds-api that they are gone.
    return { ...target, deletedWorkers: [...deletedWorkers, ...gone] };
  } catch (error) {
    if (!isStarting(error)) throw error;
    return target;
  }
}
