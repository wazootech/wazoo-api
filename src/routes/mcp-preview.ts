import * as z from "zod/v4";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { requireScope } from "../lib/http";
import { MCP_DELETE_SCOPE } from "../lib/scopes";
import { callWorld } from "../lib/mcp-call";
import type { Change } from "../lib/mcp-change";
import type { WriteDeps } from "../lib/mcp-tokens";
import { finishDrop } from "./mcp-lifecycle";
import type { WorldRow } from "./worlds/shared";

const preview = z
  .object({
    revision: z.string().min(1),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    violations: z.array(z.unknown()),
  })
  .passthrough();

/** requireChangeScope keeps deletions behind the opt-in worlds.delete scope. */
export function requireChangeScope(
  c: Context<AppEnv>,
  { kind }: Pick<Change, "kind">,
) {
  if (kind === "delete" || kind === "drop") requireScope(c, MCP_DELETE_SCOPE);
}

/**
 * previewWorld asks the Worlds API for a preview. If a world to delete is
 * definitely gone, it finishes that earlier deletion here instead.
 */
export async function previewWorld(
  c: Context<AppEnv>,
  deps: WriteDeps,
  row: WorldRow,
  change: Pick<Change, "kind">,
) {
  requireChangeScope(c, change);
  let response: unknown;
  try {
    response = await callWorld(deps, row.world_id, "mcp", { change });
  } catch (error) {
    const finished = change.kind === "drop" && (await finishDrop(deps, row));
    if (!finished) throw error;
    return { finished };
  }
  const result = preview.parse(response);
  // Replacing a value with one already stored would only remove a fact.
  if (change.kind === "update" && result.removed.length && !result.added.length)
    throw new Error(
      "The new value is already stored, so this would only delete previousObject. Use wazoo_delete_quad, which needs the worlds.delete scope.",
    );
  return { result };
}
