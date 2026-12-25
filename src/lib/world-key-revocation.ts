import { deleteApiKey, listApiKeys } from "@wazootech/worlds-client";
import { z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import type { Bindings } from "../env";
import { db } from "./db";
import { worldsAdminClient } from "./worlds-client";

type AdminClient = ReturnType<typeof worldsAdminClient>;

// Reject incomplete inventories before using an admin credential to revoke keys.
const inventory = z.array(
  z.object({
    uid: z.string().min(1),
    namespace: z.string().min(1),
    worldId: z.string().min(1).nullish(),
  }),
);

async function revoke(client: AdminClient, keyId: string) {
  const result = await deleteApiKey({ client, path: { keyId } });
  // Another request may already have revoked the same key.
  if (result.response?.status !== 204 && result.response?.status !== 404) {
    throw new Error("Unconfirmed key revocation");
  }
}

/** revokeWorldKeys waits for every matching key, including on partial failure. */
export async function revokeWorldKeys(
  env: Bindings,
  namespace: string,
  worldId: string,
) {
  const client = worldsAdminClient(env);
  try {
    const { data } = await listApiKeys({ client, query: { namespace } });
    const keys = inventory
      .parse(data?.keys)
      .filter((key) => key.namespace === namespace && key.worldId === worldId);
    const results = await Promise.allSettled(
      keys.map((key) => revoke(client, key.uid)),
    );
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Incomplete revocation");
  } catch {
    throw new HTTPException(502, {
      message:
        "World suspended on the platform. Retry suspension to finish revoking World keys.",
    });
  }
}

/** confirmActiveGrant closes the race with suspension while a key was being minted. */
export async function confirmActiveGrant(
  env: Bindings,
  namespace: string,
  worldId: string,
  keyId: string,
) {
  const current = await db(env)
    .prepare("SELECT state FROM worlds WHERE user_uid = ? AND world_id = ?")
    .bind(namespace, worldId)
    .first<{ state: string }>();
  if (current?.state === "active") return;
  try {
    await revoke(worldsAdminClient(env), keyId);
  } catch {
    throw new HTTPException(502, {
      message: "Could not revoke a new key for an inactive World",
    });
  }
  throw new HTTPException(409, {
    message: "World became inactive during key issuance",
  });
}
