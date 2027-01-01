import type { McpServer } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import * as z from "zod/v4";
import type { AppEnv } from "../env";
import { requireScope } from "../lib/http";
import { MCP_DELETE_SCOPE } from "../lib/scopes";
import { toolError, toolResult } from "../lib/mcp-result";
import type { McpDeps } from "../lib/mcp-worlds";
import {
  createInput,
  deleteInput,
  updateInput,
  dropInput,
  type Change,
} from "../lib/mcp-change";
import { prepare, confirm } from "./mcp-apply";

/**
 * registerWriteTools registers the previews and a single token-only
 * confirmation. Delete tools appear only with the opt-in worlds.delete scope.
 */
export function registerWriteTools(
  server: McpServer,
  c: Context<AppEnv>,
  context: McpDeps,
) {
  const deps = { ...context, clientUid: c.get("auth").tokenId };
  async function run(action: () => Promise<unknown>) {
    try {
      requireScope(c, "worlds.write");
      return toolResult(await action());
    } catch (error) {
      return toolError(error);
    }
  }
  const preview = (change: Change) => run(() => prepare(c, deps, change));
  const annotations = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  };
  const suffix =
    " Review the preview before calling wazoo_confirm. Tokens expire in five minutes.";
  server.registerTool(
    "wazoo_create_world",
    {
      description: "Preview a new world with optional SHACL triples." + suffix,
      inputSchema: createInput,
      annotations,
    },
    (args) => preview({ ...args, kind: "create" }),
  );
  server.registerTool(
    "wazoo_update_quad",
    {
      description:
        "Preview adding a fact. Set previousObject to replace an exact value. Use absolute IRIs and a string or {iri} object. It cannot only delete a fact." +
        suffix,
      inputSchema: updateInput,
      annotations,
    },
    (args) => preview({ ...args, kind: "update" }),
  );
  server.registerTool(
    "wazoo_confirm",
    {
      description:
        "Apply a preview once. If the response is lost, read the world before retrying.",
      inputSchema: z.strictObject({ token: z.string().length(72) }),
      annotations,
    },
    ({ token }) => run(() => confirm(c, deps, token)),
  );
  if (!c.get("auth").scope.split(/\s+/).includes(MCP_DELETE_SCOPE)) return;
  server.registerTool(
    "wazoo_delete_quad",
    {
      description: "Preview removing one exact fact." + suffix,
      inputSchema: deleteInput,
      annotations,
    },
    (args) => preview({ ...args, kind: "delete" }),
  );
  server.registerTool(
    "wazoo_delete_world",
    {
      description:
        "Preview soft deletion of a world. You have 30 days to restore it." +
        suffix,
      inputSchema: dropInput,
      annotations,
    },
    (args) => preview({ ...args, kind: "drop" }),
  );
}
