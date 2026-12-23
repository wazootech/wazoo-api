import { getWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../env";
import {
  writeWorldState,
  type WrittenState,
} from "../routes/worlds/state-writes";
import { db } from "./db";
import { worldsAdminClient, worldsApiError } from "./worlds-client";

/** How many worlds one run looks at, and how long that may take. */
export const REPEAT = { worlds: 20, maxMs: 60_000 };

/** How long one try to resume a world may take, also after the run's limit. */
const RESUME_MS = 10_000;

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

/** Takes back this job's suspension of a world that an admin just resumed. */
async function resumeAgain(env: Bindings, worldId: string): Promise<void> {
  const resume = () =>
    writeWorldState(env, worldId, "ACTIVE", AbortSignal.timeout(RESUME_MS));
  const failure = (await resume()) && (await resume());
  if (failure) {
    throw new Error(
      `still suspended in worlds-api, resume it again: ${failure}`,
    );
  }
}

/**
 * Suspends the world in worlds-api if it is active there. Then it reads the row
 * again: if an admin resumed the world in the meantime, it resumes it there too.
 */
async function repeat(
  env: Bindings,
  worldId: string,
  signal: AbortSignal,
): Promise<void> {
  const res = await getWorld({
    client: worldsAdminClient(env),
    path: { worldId },
    signal,
  });
  if (res.response?.status === 404) return;
  if (res.error || !res.response?.ok) throw new Error(worldsApiError(res));
  if (res.data?.state !== "active") return;
  if ((await wantedState(env, worldId)) !== "SUSPENDED") return;
  const failure = await writeWorldState(env, worldId, "SUSPENDED", signal);
  // A call that failed may have arrived, so this comes first.
  const wanted = await wantedState(env, worldId);
  if (wanted === "ACTIVE") return resumeAgain(env, worldId);
  if (failure !== null && wanted === "SUSPENDED") throw new Error(failure);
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
      await repeat(env, worldId, deadline);
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : "unknown";
      console.error(`could not repeat a suspension: ${message}`, { worldId });
    }
  }
  if (failed > 0) throw new Error(`${failed} suspensions were not repeated`);
}
