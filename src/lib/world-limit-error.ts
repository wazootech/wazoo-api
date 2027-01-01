import type { Context } from "hono";
import type { AppEnv } from "../env";
import { oauthConfig } from "./cloudflare/oauth";
import { quotaError, type QuotaStatus } from "./quota";
import { nextStorageLocation } from "./storage-location";
import { MAX_WORLDS } from "./world-limit";

/**
 * canConnectForMore says whether connecting Cloudflare would make room for a new
 * world: the limit is the one on our storage, and the user can connect.
 */
async function canConnectForMore(
  env: AppEnv["Bindings"],
  userUid: string,
  { limitQuantity = MAX_WORLDS }: QuotaStatus,
): Promise<boolean> {
  return (
    limitQuantity < MAX_WORLDS &&
    (await oauthConfig(env, userUid)) !== null &&
    (await nextStorageLocation(env, userUid)) === "WAZOO"
  );
}

/**
 * worldLimitMessage says how many worlds an account can have, and what makes
 * room for another. Pass `creatorUid` only for a new world: a restored one goes
 * back to where it was, so connecting Cloudflare doesn't help it.
 */
export async function worldLimitMessage(
  env: AppEnv["Bindings"],
  quota: QuotaStatus,
  creatorUid?: string,
): Promise<string> {
  const remove =
    quota.limitQuantity === 1
      ? "Your account can have 1 World. Delete it to make room for another."
      : `Your account can have ${quota.limitQuantity} Worlds. Delete one to make room for another.`;
  const canConnect =
    creatorUid !== undefined &&
    (await canConnectForMore(env, creatorUid, quota));
  return canConnect
    ? `${remove} To have up to ${MAX_WORLDS}, connect your own Cloudflare account in the Console, under Settings.`
    : remove;
}

/** worldLimitError refuses one more world with {@link worldLimitMessage}. */
export async function worldLimitError(
  c: Context<AppEnv>,
  quota: QuotaStatus,
  creatorUid?: string,
) {
  return quotaError(c, await worldLimitMessage(c.env, quota, creatorUid), {
    ...quota,
    state: "THROTTLED",
    reason: "MAX_WORLDS_EXCEEDED",
  });
}
