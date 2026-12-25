import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { db, now } from "../../lib/db";
import { isAdmin } from "../../lib/http";
import {
  auditPlatformSuspension,
  holdPlatformSuspension,
  requireNoPlatformSuspension,
} from "../../lib/platform-suspension";
import { worldForUser, type WorldRow } from "./shared";
import { writeWorldState, type WrittenState } from "./state-writes";

/** What came of a change: done, not possible for a deleted world, or refused by worlds-api. */
export type StateChange = "changed" | "deleted" | { failure: string };

/** Records a state unless `condition` no longer holds. A deleted world stays deleted. */
async function record(
  c: Context<AppEnv>,
  world: WorldRow,
  change: string,
  at: string,
  condition = "",
): Promise<boolean> {
  const { changes } = await db(c.env)
    .prepare(
      `UPDATE worlds SET ${change}, update_time = ? WHERE user_uid = ? AND world_id = ? AND state != 'deleted' ${condition}`,
    )
    .bind(at, world.user_uid, world.world_id)
    .run();
  return changes > 0;
}

/**
 * An owner's resume. The row changes only while the platform has not suspended
 * the world, and before worlds-api hears of it. A suspension that arrives after
 * that finds the world active, so it is checked again at the end.
 */
async function resumeAsOwner(
  c: Context<AppEnv>,
  world: WorldRow,
): Promise<StateChange> {
  const at = now();
  const free = "AND suspended_by_platform = 0";
  if (!(await record(c, world, "state = 'active'", at, free))) {
    const current = await worldForUser(c, world.user_uid, world.world_id);
    if (current) requireNoPlatformSuspension(c, current);
    return "deleted";
  }
  const failure = await writeWorldState(c.env, world.world_id, "ACTIVE");
  await holdPlatformSuspension(c, world);
  if (failure === null) return "changed";
  if (world.state === "suspended") {
    await record(c, world, "state = 'suspended'", now(), free);
  }
  return { failure };
}

/**
 * suspendAsPlatform records the suspension first, so that no resume can start
 * after it. It stays recorded when worlds-api fails; repeat it then.
 */
async function suspendAsPlatform(
  c: Context<AppEnv>,
  world: WorldRow,
): Promise<StateChange> {
  const change = "state = 'suspended', suspended_by_platform = 1";
  if (!(await record(c, world, change, now()))) return "deleted";
  await auditPlatformSuspension(c, world, "SUSPENDED");
  const failure = await writeWorldState(c.env, world.world_id, "SUSPENDED");
  return failure === null ? "changed" : { failure };
}

/**
 * resumeAsPlatform records the end of the suspension first, so that the hourly
 * job, which reads the record after its own call, can't undo the resume.
 */
async function resumeAsPlatform(
  c: Context<AppEnv>,
  world: WorldRow,
): Promise<StateChange> {
  const at = now();
  const change = "state = 'active', suspended_by_platform = 0";
  if (!(await record(c, world, change, at))) return "deleted";
  const failure = await writeWorldState(c.env, world.world_id, "ACTIVE");
  if (failure === null) {
    await auditPlatformSuspension(c, world, "ACTIVE");
    return "changed";
  }
  if (world.state === "suspended") {
    // Put it back, unless someone changed it since then.
    const flag = world.suspended_by_platform ? 1 : 0;
    const before = `state = 'suspended', suspended_by_platform = ${flag}`;
    await record(c, world, before, now(), `AND update_time = '${at}'`);
  }
  return { failure };
}

/**
 * changeState suspends or resumes a world, here and in worlds-api, which
 * enforces it. A suspended world counts toward the limit, so resuming it takes
 * no place. A deleted one does not, so only restoring it can make it active.
 */
export async function changeState(
  c: Context<AppEnv>,
  world: WorldRow,
  state: WrittenState,
): Promise<StateChange> {
  const admin = isAdmin(c);
  if (admin && state === "SUSPENDED") return suspendAsPlatform(c, world);
  if (state === "ACTIVE") {
    return admin ? resumeAsPlatform(c, world) : resumeAsOwner(c, world);
  }

  // It takes effect here only once worlds-api confirms it.
  const failure = await writeWorldState(c.env, world.world_id, state);
  if (failure !== null) return { failure };
  return (await record(c, world, "state = 'suspended'", now()))
    ? "changed"
    : "deleted";
}
