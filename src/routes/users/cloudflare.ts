import type { Context } from "hono";
import type { AppEnv } from "../../env";
import {
  ConnectError,
  connectErrorResponse,
} from "../../lib/cloudflare/errors";
import { isSettingUp, readConnection } from "../../lib/cloudflare/store";
import { connectionView } from "../../lib/cloudflare/view";
import type { CloudflareConnection } from "../cloudflare/schemas";

/** connectionOrError returns the connection, null when there never was one, or our answer. */
export async function connectionOrError(
  c: Context<AppEnv>,
  userUid: string,
): Promise<
  | { connection: CloudflareConnection | null }
  | { failed: ReturnType<typeof connectErrorResponse> }
> {
  try {
    const connection = await connectionView(c.env, userUid);
    const never =
      connection.state === "NOT_CONNECTED" && !connection.accessUnconfirmedTime;
    return { connection: never ? null : connection };
  } catch (error) {
    if (!(error instanceof ConnectError)) throw error;
    return { failed: connectErrorResponse(c, error) };
  }
}

/** setupRunning returns the refusal while a Cloudflare setup is running, else null. */
export async function setupRunning(c: Context<AppEnv>, userUid: string) {
  if (!isSettingUp(await readConnection(c.env, userUid))) return null;
  return connectErrorResponse(c, new ConnectError("CLOUDFLARE_SETUP_RUNNING"));
}
