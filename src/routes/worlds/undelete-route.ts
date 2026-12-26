import { createRoute, z } from "@hono/zod-openapi";
import {
  DatabaseUnavailableSchema,
  ErrorResponseSchema,
  WorldSingleSchema,
  worldIdParam,
  emailQuery,
} from "../../lib/schemas";

/** undeleteRoute is POST /v1/worlds/{worldId}/undelete. */
export const undeleteRoute = createRoute({
  method: "post",
  path: "/v1/worlds/{worldId}/undelete",
  tags: ["Worlds"],
  operationId: "undeleteWorld",
  summary: "Undelete world",
  "x-mint": { metadata: { title: "Undelete world" } },
  security: [{ bearerPlatformToken: [] }],
  request: { params: worldIdParam, query: emailQuery },
  responses: {
    200: {
      description: "Restored World",
      content: { "application/json": { schema: WorldSingleSchema } },
    },
    400: {
      description: "Bad request",
      content: {
        "application/json": {
          schema: z.object({
            error: z.object({ code: z.string(), message: z.string() }),
          }),
        },
      },
    },
    409: {
      description:
        "The World can't be restored as things are now (code WORLD_RESTORE_BLOCKED), or another request is restoring or changing it (code WORLD_BUSY). The message says why.",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    410: {
      description: "The World's data no longer exists (code WORLD_GONE)",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    429: {
      description: "The account has no room for another World",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    503: {
      description:
        "The World's database is lost or can't be reached (code WORLD_DATABASE_UNAVAILABLE). `retryable` says whether trying again can help.",
      content: { "application/json": { schema: DatabaseUnavailableSchema } },
    },
  },
});
