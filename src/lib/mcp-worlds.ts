import { callWorld } from "./mcp-call";
import { purgeExpired } from "./mcp-tokens";
import type { AppEnv } from "../env";
import { db, first } from "./db";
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
  // Cleanup must not fail a read; the next call tries again.
  await purgeExpired(deps.env).catch(() => undefined);
  // Control-plane list, scoped to the caller (memory#159): the data-plane
  // GET /worlds with a broad key would list every user's worlds.
  const rows = await db(deps.env)
    .prepare(
      "SELECT w.*,d.description FROM worlds w LEFT JOIN mcp_world_descriptions d USING(world_id) WHERE user_uid = ? AND state != 'deleted' ORDER BY create_time DESC",
    )
    .bind(deps.userUid)
    .all<WorldRow>();
  return {
    worlds: (rows.results ?? []).map((row) => ({
      ...worldResource(row),
      ...(row.description ? { description: row.description } : {}),
    })),
  };
}
