import type { McpServer } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import * as z from "zod/v4";
import type { AppEnv } from "../env";
import { requireScope } from "../lib/http";
import { toolError, toolResult } from "../lib/mcp-result";
import { runQuadWrite, type McpDeps } from "../lib/mcp-worlds";
import { worldId } from "../lib/schemas";
import { provisionWorld } from "./worlds/create";

const annotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
};
const iri = z
  .string()
  .max(2048)
  .regex(/^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>"{}|^`\\\p{Cc}]+$/u);
const term = z.union([z.string().max(8192), z.strictObject({ iri })]);
const quad = z.strictObject({
  worldId,
  subject: iri,
  predicate: iri,
  object: term,
  graph: iri.optional(),
});

function statement(args: z.output<typeof quad>) {
  const object =
    typeof args.object === "string"
      ? JSON.stringify(args.object)
      : `<${args.object.iri}>`;
  const triple = `<${args.subject}> <${args.predicate}> ${object} .`;
  return args.graph ? `GRAPH <${args.graph}> { ${triple} }` : triple;
}

const update = quad.extend({ previousObject: term.optional() });

/** A single conditional update preserves other values and skips stale matches. */
function mutation(verb: "INSERT" | "DELETE", args: z.output<typeof update>) {
  const fact = statement(args);
  if (verb === "INSERT" && args.previousObject !== undefined) {
    const previous = statement({ ...args, object: args.previousObject });
    return `DELETE { ${previous} } INSERT { ${fact} } WHERE { ${previous} }`;
  }
  return `${verb} DATA { ${fact} }`;
}

/** registerWriteTools adds scoped provisioning and exact RDF mutations. */
export function registerWriteTools(
  server: McpServer,
  c: Context<AppEnv>,
  deps: McpDeps,
) {
  server.registerTool(
    "wazoo_create_world",
    {
      description:
        "Create a world in your account. The name becomes its display name.",
      inputSchema: z.strictObject({ name: z.string().trim().min(1).max(256) }),
      annotations,
    },
    async ({ name }) => {
      try {
        const res: Response = await provisionWorld(c, {
          displayName: name,
          region: "auto",
        });
        const result: unknown = await res.json();
        return res.ok
          ? toolResult(result)
          : { ...toolResult(result), isError: true };
      } catch (error) {
        return toolError(error);
      }
    },
  );
  for (const [name, verb] of [
    ["wazoo_update_quad", "INSERT"],
    ["wazoo_delete_quad", "DELETE"],
  ] as const) {
    server.registerTool(
      name,
      {
        description: `${verb === "INSERT" ? "Add one fact, or set previousObject to replace" : "Remove"} one exact fact. Use absolute IRIs for subject, predicate and optional graph. Pass a string literal or {iri: "..."} as object. Other values stay unchanged.`,
        inputSchema: verb === "INSERT" ? update : quad,
        annotations,
      },
      async (args) => {
        try {
          requireScope(c, "worlds.write");
          return toolResult(
            await runQuadWrite(deps, args.worldId, mutation(verb, args)),
          );
        } catch (error) {
          return toolError(error);
        }
      },
    );
  }
}
