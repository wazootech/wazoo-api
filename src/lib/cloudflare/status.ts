import type { CloudflareConnection } from "../../routes/cloudflare/schemas";
import type { ConnectErrorCode } from "./errors";
import {
  UPDATING,
  isSettingUp,
  isUnfinished,
  type StoredConnection,
} from "./store";
import { connectorProblem, type UpstreamConnection } from "./worlds-types";

const LOST = "CLOUDFLARE_DATABASE_LOST";
const UNCLEAR = "CLOUDFLARE_DATABASE_UNCLEAR";
const CHANGED = "CLOUDFLARE_DATABASE_CHANGED";

/** Status is the state of a connection, and what is wrong with it. */
export type Status = {
  state: CloudflareConnection["state"];
  problem: ConnectErrorCode | null;
};

/** status puts what we recorded and what worlds-api found together. */
export function status(
  stored: StoredConnection,
  upstream?: UpstreamConnection,
): Status {
  const { row } = stored;
  if (isSettingUp(stored)) return { state: "SETTING_UP", problem: null };
  // worlds-api erased it, for example in an account deletion that stopped halfway.
  if (row.connect_time && !upstream) {
    return { state: "DISCONNECTED", problem: null };
  }
  // A setup that ends removes its time, so one that is still there was cut off.
  // Not when its new Worker was the only thing left to wait for. But a disconnect
  // that was cut off can also leave that notice.
  const isWaiting =
    row.problem === UPDATING && upstream?.state !== "disconnected";
  const problem =
    row.setup_expire_time && !isUnfinished(row) && !isWaiting
      ? "CLOUDFLARE_SETUP_INTERRUPTED"
      : row.problem;
  const check = upstream?.check;
  const failed =
    check && !check.ok
      ? (connectorProblem(check.code) ?? "CLOUDFLARE_CHECK_FAILED")
      : null;
  if (upstream?.state === "blocked" || failed === CHANGED) {
    return { state: "DATABASE_CHANGED", problem: CHANGED };
  }
  if (
    (failed === LOST && problem !== UNCLEAR) ||
    (problem === LOST && !check?.ok)
  ) {
    return { state: "DATABASE_LOST", problem: LOST };
  }
  if (problem === UNCLEAR) {
    // Solved once the database answers again.
    return check?.ok
      ? { state: "CONNECTED", problem: null }
      : { state: "DATABASE_LOST", problem };
  }
  if (row.disconnect_time) return { state: "DISCONNECTED", problem };
  if (!row.connect_time) {
    return {
      state: "SETUP_FAILED",
      problem: problem ?? "CLOUDFLARE_SETUP_FAILED",
    };
  }
  if (failed) return { state: "UNREACHABLE", problem: failed };
  return { state: "CONNECTED", problem };
}
