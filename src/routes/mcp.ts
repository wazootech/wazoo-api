import { provenanceInput } from "./mcp-provenance";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import {
  runListWorlds,
  runProvenance,
  runSearchWorlds,
  runSparqlQuery,
  type McpDeps,
} from "../lib/mcp-worlds";
import { requireScope } from "../lib/http";
import * as z from "zod/v4";
import { searchInput } from "./mcp-search";
import {
  SPARQL_QUERY_DESCRIPTION,
  SPARQL_TRUNCATED_NOTICE,
  sparqlQueryInput,
} from "./mcp-sparql";

import { registerWriteTools } from "./mcp-write";
import { toolResult, toolError } from "../lib/mcp-result";

function buildServer(c: Context<AppEnv>, deps: McpDeps): McpServer {
  const server = new McpServer({ name: "wazoo", version: "0.1.0" });

  server.registerTool(
    "wazoo_search_worlds",
    {
      description:
        "Search by keyword and also by meaning when the world has embeddings. The result’s mode tells you which search ran.",
      inputSchema: searchInput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return toolResult(await runSearchWorlds(deps, args));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "wazoo_sparql_query",
    {
      description: SPARQL_QUERY_DESCRIPTION,
      inputSchema: sparqlQueryInput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ worldId, query }) => {
      try {
        const answer = await runSparqlQuery(deps, { worldId, query });
        const result = toolResult(answer.body);
        if (answer.truncated) {
          result.content.push({ type: "text", text: SPARQL_TRUNCATED_NOTICE });
        }
        return result;
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "wazoo_get_provenance",
    {
      description:
        "Look up when a subject’s current facts were written or removed, by which API key and from what source. Facts without a recorded event omit the writer and time. Deleted facts return nothing.",
      inputSchema: provenanceInput,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return toolResult(await runProvenance(deps, args));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "wazoo_list_worlds",
    {
      description: "List all worlds accessible to the authenticated user",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      try {
        return toolResult(await runListWorlds(deps));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  if (c.get("auth").scope.split(/\s+/).includes("worlds.write")) {
    registerWriteTools(server, c, deps);
  }
  return server;
}

/**
 * registerMcpRoute registers the Streamable HTTP MCP endpoint at /mcp.
 *
 * The server uses the caller's bearer platform token (requireAuth in
 * src/index.ts). Every world-scoped call is bound to the caller's own
 * worlds (memory#73 / #159).
 *
 * - Before contacting worlds-api for an existing world, resolve worldId
 *   against the control-plane `worlds` table for the authenticated user.
 *   An unowned world looks the same as a missing world.
 * - Mint a credential per call through the same namespace path as
 *   /v1/worlds/{id}/auth/tokens. Bind it to the user UID and world ID,
 *   then revoke it after use. There is no process-wide WORLDS_TOKEN.
 *   Creation uses a namespace credential until the new world has an ID
 *   and its initial schema has been imported.
 * - Serve wazoo_list_worlds from the control plane so a broad data-plane
 *   credential cannot list another user's worlds.
 *
 * Read tools require worlds.read.
 * - wazoo_search_worlds performs keyword search with optional semantic search.
 * - wazoo_sparql_query runs a SPARQL query against a world.
 * - wazoo_get_provenance reads the history of current facts.
 * - wazoo_list_worlds lists the authenticated user's accessible worlds.
 *
 * Write tools also require worlds.write.
 * - wazoo_create_world previews creation with an optional description and schema.
 * - wazoo_update_quad previews adding or replacing a fact.
 * - wazoo_confirm applies a preview using a single-use, five-minute token.
 *
 * Delete tools also require worlds.delete, which no token has by default.
 * - wazoo_delete_quad previews removing an exact fact.
 * - wazoo_delete_world previews soft deletion of a world.
 */
export function registerMcpRoute(app: OpenAPIHono<AppEnv>) {
  app.all("/mcp", (c: Context<AppEnv>) => {
    // requireAuth middleware normally populates this; keep the in-route check
    // so the endpoint fails closed even where the middleware is not mounted.
    const auth = c.get("auth");
    if (!auth) {
      throw new HTTPException(401, { message: "Missing platform API token" });
    }
    requireScope(c, "worlds.read");
    // World scoping needs a user identity; admin tokens have none.
    if (!auth.userUid) {
      throw new HTTPException(403, {
        message: "MCP tools require a user platform token",
      });
    }
    const userUid: string = auth.userUid;
    const handler = createMcpHandler(() =>
      buildServer(c, {
        env: c.env,
        userUid,
        waitUntil: (promise: Promise<unknown>) =>
          c.executionCtx.waitUntil(promise),
      }),
    );
    return handler.fetch(c.req.raw);
  });
}
