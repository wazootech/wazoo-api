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
  /**
   * After a finished sign-in or "start empty": the Worker surely uses the database
   * that we recorded, so no other one is lost.
   */
  forgetLost(): Promise<void>;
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
  const save = (changes: Partial<ConnectionRow>) => {
    const { problem } = changes;
    // Copies belong to one problem. With any other result, their names go.
    const isOver =
      problem !== undefined && problem !== "CLOUDFLARE_DATABASE_UNCLEAR";
    const values = isOver ? { ...changes, database_copies: "[]" } : changes;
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
        `INSERT INTO cloudflare_resources (user_uid, account_id, account_name, connection_id, resource_name, database_id, database_name, lost_database, unused_databases, database_look_time, worker_database_id, has_index, worker_names, address)
         SELECT user_uid, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM cloudflare_connections WHERE ${CURRENT}
         ON CONFLICT (user_uid, account_id) DO UPDATE SET
           account_name = excluded.account_name, connection_id = excluded.connection_id,
           resource_name = excluded.resource_name, database_id = excluded.database_id,
           database_name = excluded.database_name, lost_database = excluded.lost_database,
           unused_databases = excluded.unused_databases, database_look_time = excluded.database_look_time,
           worker_database_id = excluded.worker_database_id,
           has_index = excluded.has_index,
           worker_names = excluded.worker_names, address = excluded.address`,
        [
          row.account_id,
          row.account_name,
          row.connection_id,
          row.resource_name,
          row.database_id,
          row.database_name,
          row.lost_database,
          row.unused_databases,
          row.database_look_time,
          row.worker_database_id,
          row.has_index,
          row.worker_names,
          row.address,
        ],
      ),
    forgetLost: () =>
      write(
        `UPDATE cloudflare_resources SET lost_database = NULL
         WHERE worker_database_id = database_id AND (user_uid, account_id) IN
           (SELECT user_uid, account_id FROM cloudflare_connections WHERE ${CURRENT})`,
        [],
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
