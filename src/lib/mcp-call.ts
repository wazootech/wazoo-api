import { confirmActiveGrant } from "./world-key-revocation";
import { db, first } from "./db";
import type { McpDeps } from "./mcp-worlds";
import type { WorldRow } from "../routes/worlds/shared";
import { createApiKey, deleteApiKey } from "@wazootech/worlds-client";
import {
  worldsAdminClient,
  worldsApiBase,
  worldsApiToolError,
  type WorldAnswer,
} from "./worlds-client";
import { INTERNAL_WORLD_KEY_TTL_SECONDS } from "./world-token-policy";
type Scope = "data:read" | "data:write";

async function scopedWorldCredential(
  deps: McpDeps,
  worldId: string,
  scope: Scope,
): Promise<{ token: string; uid?: string }> {
  const grant = {
    namespace: deps.userUid,
    worldId,
    name: "mcp",
    scopes: scope === "data:write" ? ["data:read" as const, scope] : [scope],
    ttlSeconds: INTERNAL_WORLD_KEY_TTL_SECONDS,
  };
  const res = await createApiKey({
    client: worldsAdminClient(deps.env),
    body: grant,
  });
  if (res.error || !res.data?.token) {
    throw worldsApiToolError(res, "Failed to mint a world-scoped credential");
  }
  await confirmActiveGrant(deps.env, deps.userUid, worldId, res.data.uid);
  return { token: res.data.token, uid: res.data.uid };
}

function revoke(deps: McpDeps, keyUid: string) {
  return deleteApiKey({
    client: worldsAdminClient(deps.env),
    path: { keyId: keyUid },
  }).then(
    () => undefined,
    () => undefined,
  );
}

/**
 * askWorld runs one data-plane call, then revokes its key whether or not it
 * worked. No key is minted unless the caller owns the world and it is active.
 */
export async function askWorld(
  deps: McpDeps,
  worldId: string,
  route: "search" | "sparql" | "provenance" | "mcp",
  body: unknown,
  scope: Scope = "data:read",
): Promise<WorldAnswer> {
  // Same predicate as /v1/worlds/{worldId} (worlds/shared.ts worldForUser):
  // every worlds query carries user_uid; a valid worldId alone grants nothing.
  const world = await first<WorldRow>(
    db(deps.env)
      .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
      .bind(deps.userUid, worldId),
  );
  if (world?.state !== "active") throw new Error("World not found");
  const key = await scopedWorldCredential(deps, worldId, scope);
  try {
    const res = await fetch(
      `${worldsApiBase(deps.env)}/worlds/${encodeURIComponent(worldId)}/${route}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key.token}`,
        },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      throw worldsApiToolError(
        { error: await res.json().catch(() => null), response: res },
        scope === "data:write" ? "Write failed" : "Query failed",
      );
    }
    return {
      body: await res.json(),
      truncated: res.headers.get("X-Results-Truncated") === "true",
    };
  } finally {
    if (key.uid) deps.waitUntil(revoke(deps, key.uid));
  }
}

/** callWorld is askWorld for the routes that never report missing results. */
export async function callWorld(
  ...args: Parameters<typeof askWorld>
): Promise<unknown> {
  return (await askWorld(...args)).body;
}
