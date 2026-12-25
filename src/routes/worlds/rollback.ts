import { deleteApiKey, deleteWorld } from "@wazootech/worlds-client";
import type { Bindings } from "../../env";
import { worldsAdminClient } from "../../lib/worlds-client";

/**
 * rollbackProvisioning removes a world rejected by the quota or deletion guard.
 * Log failures by world ID for reconciliation.
 */
export async function rollbackProvisioning(
  env: Bindings,
  worldId: string,
): Promise<void> {
  const client = worldsAdminClient(env);
  try {
    const res = await deleteWorld({ client, path: { worldId } });
    if (res.error && res.response?.status !== 404) {
      console.warn("provisioning rollback: world delete failed", { worldId });
    }
  } catch (error) {
    console.warn("provisioning rollback failed", {
      worldId,
      error: String(error),
    });
  }
}

/** revokeProvisioningKey retires the one-use grant. Its five-minute TTL bounds failures. */
export async function revokeProvisioningKey(env: Bindings, keyId: string) {
  try {
    const res = await deleteApiKey({
      client: worldsAdminClient(env),
      path: { keyId },
    });
    if (!res.error || res.response?.status === 404) return;
  } catch {
    // Never log upstream credentials or mask the original provisioning result.
  }
  console.warn("World provisioning key revocation failed");
}
