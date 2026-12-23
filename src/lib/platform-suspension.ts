import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { recordAdminAudit } from "./audit";
import { writeWorldState } from "../routes/worlds/state-writes";
import { db } from "./db";
import { isAdmin } from "./http";

/**
 * requireNoPlatformSuspension refuses to make a world active that the platform
 * suspended, unless an admin asks. Deleting the world does not end it.
 */
export function requireNoPlatformSuspension(
  c: Context<AppEnv>,
  world: { suspended_by_platform?: number },
): void {
  if (world.suspended_by_platform && !isAdmin(c)) throw suspendedByPlatform();
}

const suspendedByPlatform = () =>
  new HTTPException(403, {
    message:
      "Wazoo suspended this World, so only Wazoo can make it active again. Contact support.",
  });

/**
 * holdPlatformSuspension runs after worlds-api made a world active. If the
 * platform suspended it in the meantime, it suspends the world there again and
 * refuses the request.
 */
export async function holdPlatformSuspension(
  c: Context<AppEnv>,
  world: { user_uid: string; world_id: string },
): Promise<void> {
  const held = await db(c.env)
    .prepare(
      "SELECT 1 FROM worlds WHERE user_uid = ? AND world_id = ? AND suspended_by_platform = 1",
    )
    .bind(world.user_uid, world.world_id)
    .first();
  if (!held) return;
  const failure = await writeWorldState(c.env, world.world_id, "SUSPENDED");
  if (failure !== null) {
    console.error("a suspended world may be active in worlds-api", {
      worldId: world.world_id,
      failure,
    });
  }
  throw suspendedByPlatform();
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
