import type { Bindings } from "../../env";
import { startSetup, type RunningSetup } from "./running-setup";
import type { ConnectionRow, StoredConnection } from "./store";
import {
  worldsConnections,
  type Pending,
  type WorldsConnections,
} from "./worlds-api";

/** alone does `work` while no setup can run, and ends in the state it returns. */
export async function alone(
  env: Bindings,
  userUid: string,
  { row }: StoredConnection,
  work: (
    worlds: WorldsConnections,
    setup: RunningSetup,
  ) => Promise<Partial<ConnectionRow>>,
  deadline?: AbortSignal,
): Promise<void> {
  const account = { id: row.account_id, name: row.account_name };
  const pending: Pending = { changes: 0 };
  const setup = await startSetup(env, userUid, account, pending);
  let result: Partial<ConnectionRow> = {};
  try {
    const worlds = worldsConnections(env, userUid, pending, deadline);
    result = await work(worlds, setup);
  } finally {
    await setup.end(result);
  }
}
