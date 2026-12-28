import type { Bindings } from "../../env";
import { db, id, now } from "../db";
import {
  ConnectError,
  type CloudflareAccount,
  type ConnectErrorCode,
} from "./errors";
import { isTableMissing } from "./sign-ins";

/** Longer than a setup can take. After it, the setup counts as interrupted. */
const SETUP_MS = 2 * 60 * 1000;

/** ConnectionRow is how a user's connection is doing. */
export type ConnectionRow = {
  account_id: string;
  account_name: string;
  problem: ConnectErrorCode | null;
  /** A JSON list of the copies that the problem is about. */
  database_copies: string;
  setup_id: string | null;
  setup_expire_time: string | null;
  connect_time: string | null;
  disconnect_time: string | null;
};

/** Database is one that we made in the user's account. */
export type Database = { id: string; name: string };

/** copiesIn returns the copies that we stored, whatever the problem is now. */
export const copiesIn = (row: ConnectionRow): Database[] =>
  JSON.parse(row.database_copies) as Database[];

/** ResourcesRow is what we created in one Cloudflare account. */
export type ResourcesRow = {
  account_id: string;
  account_name: string;
  connection_id: string;
  resource_name: string;
  database_id: string | null;
  /** Random, and saved before we ask for the database. */
  database_name: string | null;
  /** The one that had the worlds, in JSON. Null once the connection works. */
  lost_database: string | null;
  /** A JSON list of those that never had a world. */
  unused_databases: string;
  /** When a sign-in last looked for the databases. Null from its start until then. */
  database_look_time: string | null;
  /** The one that the Worker surely uses. Null while we are not sure. */
  worker_database_id: string | null;
  has_index: number;
  /** A JSON list. */
  worker_names: string;
  address: string | null;
};

/** databaseIn returns the database that the Worker uses, once it exists. */
export const databaseIn = (
  row: Pick<ResourcesRow, "database_id" | "database_name">,
): Database | null =>
  row.database_id && row.database_name
    ? { id: row.database_id, name: row.database_name }
    : null;

/** Lost is a lost database, with the storage ID that it had. Never show that ID. */
export type Lost = Database & { storageId?: string };

/**
 * lostIn returns the database that had the worlds, until the connection works. With
 * another storage ID in use now, its worlds were given up, so it doesn't count.
 */
export const lostIn = (
  row: Pick<ResourcesRow, "lost_database"> | null,
  storageId?: string | null,
): Database | null => {
  if (!row?.lost_database) return null;
  const { storageId: earlier, ...lost } = JSON.parse(row.lost_database) as Lost;
  return storageId && earlier !== storageId ? null : lost;
};

/** StoredConnection is a connection, with what we created for it and before it. */
export type StoredConnection = {
  row: ConnectionRow;
  resources: ResourcesRow | null;
  earlier: ResourcesRow[];
};

/** readConnection returns the user's connection. Before the migration there is none. */
export async function readConnection(
  env: Bindings,
  userUid: string,
): Promise<StoredConnection | null> {
  try {
    const row = await db(env)
      .prepare("SELECT * FROM cloudflare_connections WHERE user_uid = ?")
      .bind(userUid)
      .first<ConnectionRow>();
    if (!row) return null;
    const { results } = await db(env)
      .prepare("SELECT * FROM cloudflare_resources WHERE user_uid = ?")
      .bind(userUid)
      .all<ResourcesRow>();
    const isCurrent = (one: ResourcesRow) => one.account_id === row.account_id;
    return {
      row,
      resources: results.find(isCurrent) ?? null,
      earlier: results.filter((one) => !isCurrent(one)),
    };
  } catch (error) {
    if (isTableMissing(error)) return null;
    throw error;
  }
}

/** UNFINISHED marks a "start empty" whose worlds may still be in our list. */
export const UNFINISHED = "CLOUDFLARE_START_EMPTY_UNFINISHED";

/** UPDATING marks an update whose old Worker still answered. The worlds work. */
export const UPDATING = "CLOUDFLARE_WORKER_UPDATING";

/** isUnfinished says whether worlds that the user gave up may still be listed. */
export const isUnfinished = (row?: ConnectionRow): boolean =>
  row?.problem === UNFINISHED;

/** isSettingUp says whether a setup is running now. */
export const isSettingUp = (stored: StoredConnection | null): boolean =>
  !!stored?.row.setup_expire_time && stored.row.setup_expire_time > now();

/** beginSetup makes this the user's only running setup, and returns its ID. */
export async function beginSetup(
  env: Bindings,
  userUid: string,
  account: CloudflareAccount,
): Promise<string> {
  const setupId = id();
  const expireTime = new Date(Date.now() + SETUP_MS).toISOString();
  // An account that is being deleted gets no new connection.
  const { changes } = await db(env)
    .prepare(
      `INSERT INTO cloudflare_connections (user_uid, account_id, account_name, setup_id, setup_expire_time)
       SELECT uid, ?, ?, ?, ? FROM users WHERE uid = ? AND state = 'active'
       ON CONFLICT (user_uid) DO UPDATE SET
         setup_id = excluded.setup_id, setup_expire_time = excluded.setup_expire_time
       WHERE setup_expire_time IS NULL OR setup_expire_time <= ?`,
    )
    .bind(account.id, account.name, setupId, expireTime, userUid, now())
    .run();
  if (changes === 0) throw new ConnectError("CLOUDFLARE_SETUP_RUNNING");
  return setupId;
}
