import { askWorld, callWorld } from "./mcp-call";
import { purgeExpired } from "./mcp-tokens";
import type { AppEnv } from "../env";
import { db } from "./db";
import { syncDeletedWorlds } from "./deleted-worlds";
import type {
  ProvenanceRequest,
  SearchRequest,
} from "@wazootech/worlds-client";
import type { WorldAnswer } from "./worlds-client";
import { worldResource, type WorldRow } from "../routes/worlds/shared";

/**
 * World-scoped tool backends for the /mcp route (wazoo-api#159).
 *
 * Every world-scoped call goes through callWorld, which resolves worldId
 * against the control-plane `worlds` table for the authenticated user before
 * any data-plane call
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

/** SearchArgs selects the owned world for a Worlds API search. */
type SearchArgs = SearchRequest & { worldId: string };

/** runSearchWorlds searches an active world owned by the caller. */
export async function runSearchWorlds(
  deps: McpDeps,
  args: SearchArgs,
): Promise<unknown> {
  return callWorld(deps, args.worldId, "search", {
    query: args.query,
    filter: args.filter,
    minScore: args.minScore,
    limit: args.limit ?? 10,
  });
}

/** runSparqlQuery queries an owned world and says if results were left out. */
export async function runSparqlQuery(
  deps: McpDeps,
  args: { worldId: string; query: string },
): Promise<WorldAnswer> {
  return askWorld(deps, args.worldId, "sparql", { query: args.query });
}

/** runProvenance reads recorded events for a subject in an owned world. */
export async function runProvenance(
  deps: McpDeps,
  { worldId, ...body }: ProvenanceRequest & { worldId: string },
) {
  try {
    return await callWorld(deps, worldId, "provenance", body);
  } catch (error) {
    // The Worlds API suggests a PATCH that platform callers cannot send.
    if (String(error).includes("PROVENANCE_NOT_ENABLED")) {
      throw new Error(
        "PROVENANCE_NOT_ENABLED: Provenance is off for this world. Turn on Recording on the world's Provenance page at https://console.wazoo.dev. Changes made while it is off are never recorded.",
        { cause: error },
      );
    }
    throw error;
  }
}

export async function runListWorlds(deps: McpDeps): Promise<unknown> {
  // Cleanup must not fail a read; the next call tries again.
  await purgeExpired(deps.env).catch(() => undefined);
  // Control-plane list, scoped to the caller (memory#159): the data-plane
  // GET /worlds with a broad key would list every user's worlds.
  await syncDeletedWorlds(deps.env, deps.userUid);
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
