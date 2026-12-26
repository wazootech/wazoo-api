import type { Bindings } from "../../env";
import { alone } from "./alone";
import { ConnectError } from "./errors";
import { removeGivenUp } from "./given-up";
import { markConnected } from "./install";
import {
  UPDATING,
  isUnfinished,
  readConnection,
  type StoredConnection,
} from "./store";
import type { WorldsConnections } from "./worlds-api";
import type { UpstreamConnection } from "./worlds-types";

/** whySilent looks closer when no Worker answered: its database may be gone. */
async function whySilent(
  error: unknown,
  worlds: WorldsConnections,
  id: string,
): Promise<unknown> {
  const silent =
    error instanceof ConnectError &&
    error.code === "CLOUDFLARE_WORKER_UNREACHABLE";
  if (!silent) return error;
  const found = await worlds.get(id).catch(() => null);
  const check = found?.connection.check;
  return check && !check.ok && check.code === "DATABASE_UNREACHABLE"
    ? new ConnectError("CLOUDFLARE_DATABASE_UNREACHABLE")
    : error;
}

/**
 * isStillOld says whether the Worker from before an update still answers. We don't
 * record what we uploaded, so it goes by the newest version and by the index. After
 * a sign-in that left out an existing index, only the next sign-in ends the notice.
 */
const isStillOld = (
  { resources }: StoredConnection,
  { version, latestVersion, vectors }: UpstreamConnection,
): boolean =>
  version !== latestVersion || vectors !== (resources?.has_index === 1);

/**
 * recheck uses the newest Worker again, without a sign-in at Cloudflare. It
 * returns the connection.
 */
export async function recheck(
  env: Bindings,
  userUid: string,
): Promise<UpstreamConnection> {
  const stored = await readConnection(env, userUid);
  const { connection_id: id, address } = stored?.resources ?? {};
  if (!stored || !id || !address || stored.row.disconnect_time) {
    throw new ConnectError("CLOUDFLARE_SIGN_IN_NEEDED");
  }
  let result: UpstreamConnection | undefined;
  await alone(env, userUid, stored, async (worlds, setup) => {
    const { connection } = await worlds
      .activate(id, address)
      .catch(async (error: unknown) => {
        throw await whySilent(error, worlds, id);
      });
    result = connection;
    const { removedWorldIds = [] } = connection;
    const connected = markConnected(stored, stored.row.account_id);
    if (stored.row.problem === UPDATING && isStillOld(stored, connection)) {
      connected.problem = UPDATING;
    }
    if (!isUnfinished(stored.row) && removedWorldIds.length === 0) {
      return connected;
    }
    const running = { worlds, setup, stored };
    const rest = await removeGivenUp(env, userUid, running);
    return { ...connected, ...rest };
  });
  return result!;
}
