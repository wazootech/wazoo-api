import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { recordAdminAudit } from "./audit";
import { isAdmin } from "./http";

/**
 * requireNoPlatformSuspension refuses to make a world active that the platform
 * suspended, unless an admin asks. Deleting the world does not end it.
 */
export function requireNoPlatformSuspension(
  c: Context<AppEnv>,
  world: { suspended_by_platform?: number },
): void {
  if (!world.suspended_by_platform || isAdmin(c)) return;
  throw new HTTPException(403, {
    message:
      "Wazoo suspended this World, so only Wazoo can make it active again. Contact support.",
  });
}

/** auditPlatformSuspension records that an admin suspended or resumed a world. */
export async function auditPlatformSuspension(
  c: Context<AppEnv>,
  world: { user_uid: string; world_id: string },
  state: string,
): Promise<void> {
  await recordAdminAudit(c, {
    action: state === "ACTIVE" ? "worlds.resume" : "worlds.suspend",
    targetResourceName: `users/${world.user_uid}/worlds/${world.world_id}`,
  });
}
