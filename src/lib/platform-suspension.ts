import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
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
