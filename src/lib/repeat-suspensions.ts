import { getWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../env";
import {
  writeWorldState,
  type WrittenState,
} from "../routes/worlds/state-writes";
import { db } from "./db";
import { worldsAdminClient, worldsApiError } from "./worlds-client";

/** How many worlds one run looks at, and how long it may start new ones. */
export const REPEAT = { worlds: 20, maxMs: 60_000 };

/** How often a run follows a world whose state here changes meanwhile. */
const ROUNDS = 3;

/** The state that worlds-api should have, or null if this job has no say. */
async function wantedState(
  env: Bindings,
  worldId: string,
): Promise<WrittenState | null> {
  const row = await db(env)
    .prepare(
      "SELECT state, suspended_by_platform FROM worlds WHERE world_id = ?",
    )
    .bind(worldId)
    .first<{ state: string; suspended_by_platform: number }>();
  if (row?.state === "active") return "ACTIVE";
  return row?.state === "suspended" && row.suspended_by_platform
    ? "SUSPENDED"
    : null;
}

/**
 * Suspends the world in worlds-api if it is active there. Then it reads the row
 * again: if an admin resumed the world in the meantime, it resumes it there too.
 */
async function repeat(env: Bindings, worldId: string): Promise<void> {
  const res = await getWorld({
    client: worldsAdminClient(env),
    path: { worldId },
  });
  if (res.error || !res.response?.ok) throw new Error(worldsApiError(res));
  if (res.data?.state !== "active") return;
  let written: WrittenState = "ACTIVE";
  for (let round = 0; round < ROUNDS; round++) {
    const wanted = await wantedState(env, worldId);
    if (wanted === null || wanted === written) return;
    const failure = await writeWorldState(env, worldId, wanted);
    if (failure !== null) throw new Error(failure);
    written = wanted;
  }
}

/**
 * repeatSuspensions suspends the worlds in worlds-api that only this database
 * has as suspended by the platform, because the call to worlds-api failed. It
 * runs hourly and picks at random, so that every world has its turn.
 */
export async function repeatSuspensions(env: Bindings): Promise<void> {
  const deadline = AbortSignal.timeout(REPEAT.maxMs);
  const { results } = await db(env)
    .prepare(
      `SELECT world_id FROM worlds WHERE suspended_by_platform = 1 AND state = 'suspended'
       ORDER BY RANDOM() LIMIT ${REPEAT.worlds}`,
    )
    .all<{ world_id: string }>();
  let failed = 0;
  for (const { world_id: worldId } of results) {
    if (deadline.aborted) break;
    try {
      await repeat(env, worldId);
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : "unknown";
      console.error("could not repeat a suspension", { worldId, message });
    }
  }
  if (failed > 0) throw new Error(`${failed} suspensions were not repeated`);
}
