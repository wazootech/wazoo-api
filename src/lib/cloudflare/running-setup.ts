import type { Bindings } from "../../env";
import { db, now } from "../db";
import { ConnectError, type CloudflareAccount } from "./errors";
import { beginSetup, type ConnectionRow, type ResourcesRow } from "./store";
import type { Pending } from "./worlds-api";

/** Only the running setup may write. One that ended or ran out may not. */
const CURRENT = "user_uid = ? AND setup_id = ? AND setup_expire_time > ?";

/**
 * RunningSetup records the progress of one setup. Everything except `end` throws
 * when it is no longer the running one, so call it before each step that counts.
 */
export type RunningSetup = {
  requireCurrent(): Promise<void>;
  save(values: Partial<ConnectionRow>): Promise<void>;
  saveResources(row: ResourcesRow): Promise<void>;
  /** Records when the user gave up a connection's worlds, or that they didn't. */
  saveStartEmpty(connectionId: string, time: string | null): Promise<void>;
  /** Saves the result and lets the next setup start. */
  end(values: Partial<ConnectionRow>): Promise<void>;
};

/** startSetup makes this the user's only running setup. */
export async function startSetup(
  env: Bindings,
  userUid: string,
  account: CloudflareAccount,
  pending: Pending,
): Promise<RunningSetup> {
  const setupId = await beginSetup(env, userUid, account);
  const write = async (sql: string, values: (string | number | null)[]) => {
    const { changes } = await db(env)
      .prepare(sql)
      .bind(...values, userUid, setupId, now())
      .run();
    if (changes === 0) throw new ConnectError("CLOUDFLARE_SETUP_INTERRUPTED");
  };
  const save = (values: Partial<ConnectionRow>) => {
    const columns = Object.keys(values).map((column) => `${column} = ?`);
    return write(
      `UPDATE cloudflare_connections SET ${columns.join(", ")} WHERE ${CURRENT}`,
      Object.values(values),
    );
  };
  return {
    save,
    requireCurrent: () => save({ setup_id: setupId }),
    saveResources: (row) =>
      write(
        `INSERT INTO cloudflare_resources (user_uid, account_id, account_name, connection_id, resource_name, database_id, database_request_time, has_index, worker_names, address)
         SELECT user_uid, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM cloudflare_connections WHERE ${CURRENT}
         ON CONFLICT (user_uid, account_id) DO UPDATE SET
           account_name = excluded.account_name, connection_id = excluded.connection_id,
           resource_name = excluded.resource_name, database_id = excluded.database_id,
           database_request_time = excluded.database_request_time, has_index = excluded.has_index,
           worker_names = excluded.worker_names, address = excluded.address`,
        [
          row.account_id,
          row.account_name,
          row.connection_id,
          row.resource_name,
          row.database_id,
          row.database_request_time,
          row.has_index,
          row.worker_names,
          row.address,
        ],
      ),
    saveStartEmpty: (connectionId, time) =>
      write(
        `UPDATE cloudflare_resources SET start_empty_time = ? WHERE connection_id = ?
         AND user_uid = (SELECT user_uid FROM cloudflare_connections WHERE ${CURRENT})`,
        [time, connectionId],
      ),
    end: (values) =>
      save(
        // worlds-api may still make a change that we stopped waiting for. The
        // setup then keeps its time, so that nothing else runs until that is over.
        pending.changes > 0
          ? { setup_id: setupId, ...values }
          : { ...values, setup_id: null, setup_expire_time: null },
      ),
  };
}
