import type { Bindings } from "../../env";
import type { CloudflareConnection } from "../../routes/cloudflare/schemas";
import { connectErrorMessage } from "./errors";
import { accessUnconfirmedTime } from "./open-access";
import { status } from "./status";
import {
  databaseIn,
  isSettingUp,
  lostIn,
  readConnection,
  type Database,
  type ResourcesRow,
  type StoredConnection,
} from "./store";
import { isGone, isUnavailable, worldsConnections } from "./worlds-api";
import type { UpstreamConnection } from "./worlds-types";

const NOT_CONNECTED: CloudflareConnection = {
  state: "NOT_CONNECTED",
  problem: null,
  accountId: null,
  accountName: null,
  resources: null,
  earlierAccounts: [],
  worldCount: 0,
  databaseObjects: [],
  oldWorkers: [],
  searchByMeaning: false,
  updateAvailable: false,
  databaseBytes: null,
  connectTime: null,
  disconnectTime: null,
  accessUnconfirmedTime: null,
};

/**
 * readUpstream asks worlds-api, and through it the Worker when that is in use. Right
 * after a change that worked, `changed` is the answer when worlds-api has none.
 */
async function readUpstream(
  env: Bindings,
  userUid: string,
  stored: StoredConnection,
  changed?: UpstreamConnection,
): Promise<UpstreamConnection | undefined> {
  const { row, resources } = stored;
  if (!resources) return undefined;
  const { connection_id: id } = resources;
  const worlds = worldsConnections(env, userUid);
  if (row.connect_time && !row.disconnect_time && !isSettingUp(stored)) {
    try {
      return (await worlds.get(id)).connection;
    } catch (error) {
      if (isGone(error)) return undefined;
      if (changed && isUnavailable(error)) return changed;
      throw error;
    }
  }
  const { connections } = await worlds.list();
  return connections.find((one) => one.id === id);
}

/** What we created, or null when that is nothing. */
function created(
  row: ResourcesRow | null,
  storageId?: string | null,
): CloudflareConnection["resources"] {
  if (!row) return null;
  const { resource_name: name } = row;
  const workerNames = JSON.parse(row.worker_names) as string[];
  if (!row.database_name && !row.has_index && !workerNames.length) {
    return null;
  }
  // The one with the worlds counts, not an empty one from after the loss. Until
  // the connection works, the Worker may still use that one, so it isn't unused.
  const lost = lostIn(row, storageId);
  const database = lost ?? databaseIn(row);
  const unused = lost ? [] : (JSON.parse(row.unused_databases) as Database[]);
  return {
    databaseId: database?.id ?? null,
    databaseName: database?.name ?? row.database_name,
    unusedDatabaseNames: unused.map((one) => one.name),
    workerNames,
    indexName: row.has_index ? name : null,
  };
}

/**
 * connectionView returns the user's connection as they see it. Pass what a change
 * just returned as `changed`, so that a failed check doesn't hide that it worked.
 */
export async function connectionView(
  env: Bindings,
  userUid: string,
  changed?: UpstreamConnection,
): Promise<CloudflareConnection> {
  const stored = await readConnection(env, userUid);
  const unconfirmed = await accessUnconfirmedTime(env, userUid);
  if (!stored) return { ...NOT_CONNECTED, accessUnconfirmedTime: unconfirmed };
  const { row } = stored;
  const upstream = await readUpstream(env, userUid, stored, changed);
  const { state, problem } = status(stored, upstream);
  const check = upstream?.check;
  const { version, latestVersion } = upstream ?? {};
  return {
    state,
    problem: problem && {
      code: problem,
      message: connectErrorMessage(problem),
      // Saved together with this problem, so they are never from an earlier one.
      ...(problem === "CLOUDFLARE_DATABASE_UNCLEAR" && {
        databaseCopies: JSON.parse(row.database_copies) as Database[],
      }),
    },
    accountId: row.account_id,
    accountName: row.account_name,
    resources: created(stored.resources, upstream?.storageId),
    earlierAccounts: stored.earlier.flatMap((one) => {
      const resources = created(one);
      const { account_id: accountId, account_name: accountName } = one;
      return resources ? [{ accountId, accountName, resources }] : [];
    }),
    worldCount: upstream?.worlds ?? 0,
    databaseObjects: check?.ok === false ? (check.objects ?? []) : [],
    oldWorkers: upstream?.oldWorkers ?? [],
    searchByMeaning: upstream?.vectors ?? false,
    updateAvailable:
      state === "CONNECTED" &&
      latestVersion !== undefined &&
      version !== latestVersion,
    databaseBytes: check?.ok ? (check.databaseBytes ?? null) : null,
    connectTime: row.connect_time,
    disconnectTime: row.disconnect_time,
    accessUnconfirmedTime: unconfirmed,
  };
}
