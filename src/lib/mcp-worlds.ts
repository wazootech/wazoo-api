import { confirmActiveGrant } from "./world-key-revocation";
import type { AppEnv } from "../env";
import { db, first } from "./db";
import { createApiKey, deleteApiKey } from "@wazootech/worlds-client";
import { worldsApiToolError } from "./mcp-result";
import { worldsAdminClient } from "./worlds-client";
import { INTERNAL_WORLD_KEY_TTL_SECONDS } from "./world-token-policy";
import { worldResource, type WorldRow } from "../routes/worlds/shared";

/**
 * World-scoped tool backends for the /mcp route (wazoo-api#159).
 *
 * Every world-scoped call resolves worldId against the control-plane
 * `worlds` table for the authenticated user before any data-plane call
 * (same predicate as /v1/worlds/{worldId}; not-owned looks like
 * not-found). Data-plane credentials are minted per call through the
 * same namespace path as /v1/worlds/{id}/auth/tokens (namespace = user
 * uid, worldId bound) and revoked after use; there is no process-wide
 * WORLDS_TOKEN. runListWorlds reads the control plane, never the data
 * plane, so a broad credential can never list other users' worlds.
 */

export interface McpDeps {
  env: AppEnv["Bindings"];
  userUid: string;
  waitUntil: (promise: Promise<unknown>) => void;
}

async function ownedWorld(
  env: AppEnv["Bindings"],
  userUid: string,
  worldId: string,
): Promise<WorldRow | null> {
  // Same predicate as /v1/worlds/{worldId} (worlds/shared.ts worldForUser):
  // every worlds query carries user_uid; a valid worldId alone grants nothing.
  return first<WorldRow>(
    db(env)
      .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
      .bind(userUid, worldId),
  );
}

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
    scopes: [scope],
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

/** Runs one data-plane call, then revokes its key whether or not it worked. */
async function callWorld(
  deps: McpDeps,
  worldId: string,
  route: "search" | "sparql",
  body: unknown,
  scope: Scope = "data:read",
): Promise<unknown> {
  const key = await scopedWorldCredential(deps, worldId, scope);
  try {
    const res = await fetch(
      `${deps.env.WORLDS_API_URL.replace(/\/+$/, "")}/worlds/${worldId}/${route}`,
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
        "Query failed",
      );
    }
    return await res.json();
  } finally {
    if (key.uid) deps.waitUntil(revoke(deps, key.uid));
  }
}

export async function runSearchWorlds(
  deps: McpDeps,
  args: { worldId: string; query: string; limit?: number },
): Promise<unknown> {
  const world = await ownedWorld(deps.env, deps.userUid, args.worldId);
  if (world?.state !== "active") throw new Error("World not found");
  return callWorld(deps, world.world_id, "search", {
    query: args.query,
    limit: args.limit ?? 10,
  });
}

export async function runSparqlQuery(
  deps: McpDeps,
  args: { worldId: string; query: string },
): Promise<unknown> {
  const world = await ownedWorld(deps.env, deps.userUid, args.worldId);
  if (world?.state !== "active") throw new Error("World not found");
  return callWorld(deps, world.world_id, "sparql", { query: args.query });
}

export async function runListWorlds(deps: McpDeps): Promise<unknown> {
  // Control-plane list, scoped to the caller (memory#159): the data-plane
  // GET /worlds with a broad key would list every user's worlds.
  const rows = await db(deps.env)
    .prepare(
      "SELECT * FROM worlds WHERE user_uid = ? AND state != 'deleted' ORDER BY create_time DESC",
    )
    .bind(deps.userUid)
    .all<WorldRow>();
  return { worlds: (rows.results ?? []).map(worldResource) };
}

/** runQuadWrite limits updates to an active world owned by the caller. */
export async function runQuadWrite(
  deps: McpDeps,
  worldId: string,
  query: string,
) {
  const world = await ownedWorld(deps.env, deps.userUid, worldId);
  if (world?.state !== "active") throw new Error("World not found");
  return callWorld(deps, world.world_id, "sparql", { query }, "data:write");
}
