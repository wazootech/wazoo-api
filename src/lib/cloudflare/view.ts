import type { Bindings } from "../../env";
import type { CloudflareConnection } from "../../routes/cloudflare/schemas";
import { connectErrorMessage } from "./errors";
import { accessUnconfirmedTime } from "./open-access";
import { status } from "./status";
import {
  isSettingUp,
  readConnection,
  type ResourcesRow,
  type StoredConnection,
} from "./store";
import { isGone, worldsConnections } from "./worlds-api";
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

/** readUpstream asks worlds-api, and through it the Worker when that is in use. */
async function readUpstream(
  env: Bindings,
  userUid: string,
  stored: StoredConnection,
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
      throw error;
    }
  }
  const { connections } = await worlds.list();
  return connections.find((one) => one.id === id);
}

/** What we created, or null when that is nothing. */
function created(row: ResourcesRow | null): CloudflareConnection["resources"] {
  if (!row) return null;
  const { resource_name: name } = row;
  const workerNames = JSON.parse(row.worker_names) as string[];
  if (!row.database_request_time && !row.has_index && !workerNames.length) {
    return null;
  }
  return {
    databaseName: row.database_request_time ? name : null,
    workerNames,
    indexName: row.has_index ? name : null,
  };
}

/** connectionView returns the user's connection as they see it. */
export async function connectionView(
  env: Bindings,
  userUid: string,
): Promise<CloudflareConnection> {
  const stored = await readConnection(env, userUid);
  const unconfirmed = await accessUnconfirmedTime(env, userUid);
  if (!stored) return { ...NOT_CONNECTED, accessUnconfirmedTime: unconfirmed };
  const { row } = stored;
  const upstream = await readUpstream(env, userUid, stored);
  const { state, problem } = status(stored, upstream);
  const check = upstream?.check;
  const { version, latestVersion } = upstream ?? {};
  return {
    state,
    problem: problem && {
      code: problem,
      message: connectErrorMessage(problem),
    },
    accountId: row.account_id,
    accountName: row.account_name,
    resources: created(stored.resources),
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
