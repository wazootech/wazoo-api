import { resumeWorld, suspendWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../../env";
import { worldsAdminClient, worldsApiError } from "../../lib/worlds-client";

/** WrittenState is a state that worlds-api can be told to give a world. */
export type WrittenState = "ACTIVE" | "SUSPENDED";

/**
 * writeWorldState tells worlds-api to suspend or resume a world and waits for
 * the answer. worlds-api refuses every data request to a suspended world, so
 * this also stops keys that key revocation does not cover. Returns the error
 * message if worlds-api did not confirm the change, otherwise null.
 */
export async function writeWorldState(
  env: Bindings,
  worldId: string,
  state: WrittenState,
  signal?: AbortSignal,
): Promise<string | null> {
  const write = state === "SUSPENDED" ? suspendWorld : resumeWorld;
  const res = await write({
    client: worldsAdminClient(env),
    path: { worldId },
    signal,
  });
  return res.error || !res.response?.ok ? worldsApiError(res) : null;
}
