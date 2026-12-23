import type { Bindings } from "../../env";
import { withCloudflareAccess } from "./access";
import { chooseAccount } from "./accounts";
import { ACTIVATION, activate } from "./activate";
import { CloudflareApiError } from "./api";
import { ConnectError, type ConnectErrorCode } from "./errors";
import { install, markConnected } from "./install";
import type { OAuthConfig } from "./oauth";
import { noteAccess } from "./open-access";
import { startSetup, type RunningSetup } from "./running-setup";
import { takeSignIn, type Caller } from "./sign-ins";
import { isSettingUp, readConnection } from "./store";
import type { AccessReport } from "./tokens";
import { worldsConnections, type Pending } from "./worlds-api";

/** These say that the wrong account was chosen, not that the connection has a problem. */
const WRONG_ACCOUNT = new Set<ConnectErrorCode>([
  "CLOUDFLARE_ACCOUNT_MISMATCH",
  "CLOUDFLARE_DISCONNECT_FIRST",
]);

/** toConnectError turns any failure into one for the user, and logs the cause. */
function toConnectError(error: unknown): ConnectError {
  if (error instanceof ConnectError) return error;
  if (error instanceof CloudflareApiError && error.limitReached) {
    return new ConnectError("CLOUDFLARE_LIMIT_REACHED");
  }
  // Neither message can have the user's access: api.ts leaves the answer out.
  console.error("Cloudflare setup failed", {
    message: error instanceof Error ? error.message : "unknown",
  });
  return new ConnectError("CLOUDFLARE_SETUP_FAILED");
}

/**
 * finishSignIn does the whole setup or update after the user comes back from
 * Cloudflare. Their access ends before we wait for the Worker to answer, so a
 * dropped request can't leave it open.
 */
export async function finishSignIn(
  env: Bindings,
  config: OAuthConfig,
  caller: Caller,
  back: { state: string; code: string },
  report: AccessReport,
): Promise<void> {
  const { userUid } = caller;
  // First, so that a failure here doesn't use up the sign-in.
  const endNote = await noteAccess(env, userUid, report);
  const begin = async () => {
    const signIn = await takeSignIn(env, caller, back.state);
    const earlier = await readConnection(env, userUid);
    if (isSettingUp(earlier)) {
      throw new ConnectError("CLOUDFLARE_SETUP_RUNNING");
    }
    return { signIn, earlier };
  };
  const { signIn, earlier } = await begin().catch(async (error: unknown) => {
    await endNote();
    throw error;
  });
  const pending: Pending = { changes: 0 };
  let setup: RunningSetup | undefined;
  try {
    const codes = { code: back.code, codeVerifier: signIn.codeVerifier };
    const target = await withCloudflareAccess(
      config,
      codes,
      report,
      async (access) => {
        const { api, deadline } = access;
        const earlierId = earlier?.row.account_id ?? null;
        const account = await chooseAccount(api, signIn.accountId, earlierId);
        setup = await startSetup(env, userUid, account, pending);
        // Read again: only now can no other setup change it.
        const stored = await readConnection(env, userUid);
        if (!stored) throw new ConnectError("CLOUDFLARE_SETUP_INTERRUPTED");
        const { replaceKey } = signIn;
        const worlds = worldsConnections(env, userUid, pending, deadline);
        return install(access, { worlds, setup, stored, account, replaceKey });
      },
    ).finally(endNote);
    const worlds = worldsConnections(env, userUid, pending);
    await activate(worlds, setup!, target, ACTIVATION.waitMs);
    const stored = await readConnection(env, userUid);
    if (!stored) throw new ConnectError("CLOUDFLARE_SETUP_INTERRUPTED");
    await setup!.end(markConnected(stored, stored.row.account_id));
  } catch (cause) {
    const error = toConnectError(cause);
    await setup
      ?.end(WRONG_ACCOUNT.has(error.code) ? {} : { problem: error.code })
      // Another setup took over: its result counts, not this one's.
      .catch(() => {});
    throw error;
  }
}
