import { sha256Hex } from "./crypto";
import { db } from "./db";
import type { McpDeps } from "./mcp-worlds";

/** WriteDeps binds each preview to its user and platform credential. */
export interface WriteDeps extends McpDeps {
  clientUid: string;
}

const retry =
  "Token already used. Read the world before preparing another change.";

/** purgeExpired drops up to 100 unused previews whose five minutes have passed. */
export async function purgeExpired(env: McpDeps["env"]) {
  await db(env)
    .prepare(
      "DELETE FROM mcp_changes WHERE token_hash IN (SELECT token_hash FROM mcp_changes WHERE used_at IS NULL AND expires_at <= ? LIMIT 100)",
    )
    .bind(Date.now())
    .run();
}

/** savePreview gives a caller five minutes to accept immutable server-side input. */
export async function savePreview(
  deps: WriteDeps,
  worldId: string | null,
  payload: unknown,
) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const expiresAt = Date.now() + 300000;
  await purgeExpired(deps.env);
  await db(deps.env)
    .prepare(
      "INSERT INTO mcp_changes(token_hash,user_uid,client_uid,world_id,payload,expires_at) VALUES(?,?,?,?,?,?)",
    )
    .bind(
      await sha256Hex(token),
      deps.userUid,
      deps.clientUid,
      worldId,
      JSON.stringify(payload),
      expiresAt,
    )
    .run();
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

/** claimPreview consumes before dispatch, including when a response gets lost. */
export async function claimPreview(deps: WriteDeps, token: string) {
  const hash = await sha256Hex(token);
  const database = db(deps.env);
  const identity = [hash, deps.userUid, deps.clientUid];
  const row = await database
    .prepare(
      "SELECT payload,expires_at,used_at FROM mcp_changes WHERE token_hash=? AND user_uid=? AND client_uid=?",
    )
    .bind(...identity)
    .first<{ payload: string; expires_at: number; used_at: number | null }>();
  await purgeExpired(deps.env);
  if (!row) throw new Error("Invalid or expired token. Prepare a new preview.");
  if (row.used_at !== null) throw new Error(retry);
  const now = Date.now();
  if (row.expires_at <= now)
    throw new Error("Expired token. Prepare a new preview.");
  const result = await database
    .prepare(
      "UPDATE mcp_changes SET used_at=?,payload='{}' WHERE token_hash=? AND user_uid=? AND client_uid=? AND used_at IS NULL AND expires_at>?",
    )
    .bind(now, ...identity, now)
    .run();
  if (result.changes !== 1) throw new Error(retry);
  return { payload: JSON.parse(row.payload) as unknown, hash };
}

/** markApplied associates creation with its minted ID and records success. */
export async function markApplied(
  deps: WriteDeps,
  hash: string,
  worldId: string,
) {
  await db(deps.env)
    .prepare(
      "UPDATE mcp_changes SET world_id=?,applied_at=? WHERE token_hash=? AND user_uid=?",
    )
    .bind(worldId, Date.now(), hash, deps.userUid)
    .run();
}
