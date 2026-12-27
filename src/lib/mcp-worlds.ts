import { confirmActiveGrant } from "./world-key-revocation";
import type { AppEnv } from "../env";
import { db, first } from "./db";
import {
  createApiKey,
  deleteApiKey,
  type ProvenanceRequest,
  type SearchRequest,
} from "@wazootech/worlds-client";
import {
  worldsApiBase,
  worldsAdminClient,
  worldsApiErrorDetail,
} from "./worlds-client";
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

/**
 * scopedWorldCredential mints a one-time, read-only data-plane key bound to the
 * caller's namespace and the (already ownership-checked) world. The tools only
 * read, and /mcp asks for no more than `worlds.read`, so the key must not be
 * able to write.
 */
async function scopedWorldCredential(
  deps: McpDeps,
  worldId: string,
): Promise<{ token: string; uid?: string }> {
  const grant = {
    namespace: deps.userUid,
    worldId,
    name: "mcp",
    scopes: ["data:read" as const],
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

/** WorldAnswer is a data-plane answer, and whether it leaves out results. */
interface WorldAnswer {
  body: unknown;
  truncated: boolean;
}

/** Runs one data-plane call, then revokes its key whether or not it worked. */
async function askWorld(
  deps: McpDeps,
  worldId: string,
  route: "search" | "sparql" | "provenance",
  body: unknown,
): Promise<WorldAnswer> {
  const world = await ownedWorld(deps.env, deps.userUid, worldId);
  if (world?.state !== "active") throw new Error("World not found");
  const key = await scopedWorldCredential(deps, worldId);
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
        "Query failed",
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
async function callWorld(
  ...args: Parameters<typeof askWorld>
): Promise<unknown> {
  return (await askWorld(...args)).body;
}

interface WorldsApiFailure {
  error?: unknown;
  response?: Response;
}

function worldsApiToolError(res: WorldsApiFailure, fallback: string): Error {
  const detail = worldsApiErrorDetail(res);
  return new Error(`${fallback}: ${detail.code} ${detail.message}`);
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
  return callWorld(deps, worldId, "provenance", body);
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
