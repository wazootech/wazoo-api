import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import {
  runListWorlds,
  runSearchWorlds,
  runSparqlQuery,
  type McpDeps,
} from "../lib/mcp-worlds";
import { requireScope } from "../lib/http";
import * as z from "zod/v4";

import { registerWriteTools } from "./mcp-write";
import { toolResult, toolError } from "../lib/mcp-result";

function buildServer(c: Context<AppEnv>, deps: McpDeps): McpServer {
  const server = new McpServer({ name: "wazoo", version: "0.1.0" });

  server.registerTool(
    "wazoo_search_worlds",
    {
      description:
        "Search across world graphs using hybrid vector + pattern matching",
      inputSchema: z.object({
        worldId: z.string().describe("World ID to search"),
        query: z.string().describe("Search query"),
        limit: z.number().optional().describe("Max results (default 10)"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ worldId, query, limit }) => {
      try {
        return toolResult(
          await runSearchWorlds(deps, { worldId, query, limit }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "wazoo_sparql_query",
    {
      description: "Execute a SPARQL query against a world's RDF graph",
      inputSchema: z.object({
        worldId: z.string().describe("World ID to query"),
        query: z.string().describe("SPARQL query string"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ worldId, query }) => {
      try {
        return toolResult(await runSparqlQuery(deps, { worldId, query }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "wazoo_list_worlds",
    {
      description: "List all worlds accessible to the authenticated user",
      inputSchema: z.object({}),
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

/** registerMcpRoute binds tools to the authenticated user on each request. */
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
