import { getWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../env";
import { worldsAdminClient } from "./worlds-client";

/** How long a request may wait for the ID. */
const READ_MS = 2_000;

/**
 * readStorageId asks worlds-api for its ID of the database that has a world in
 * its owner's Cloudflare account. Only the admin key gets it, and users never
 * see it. It never throws: without an ID, for any reason, it is undefined.
 */
export async function readStorageId(
  env: Bindings,
  worldId: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const limit = AbortSignal.timeout(READ_MS);
  try {
    const { data } = await getWorld({
      client: worldsAdminClient(env),
      path: { worldId },
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const { storageId } = (data ?? {}) as { storageId?: unknown };
    return typeof storageId === "string" && storageId ? storageId : undefined;
  } catch {
    return undefined;
  }
}
