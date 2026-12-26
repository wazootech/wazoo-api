import { createRoute, z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { db, first, now } from "../../lib/db";
import { isRestoring, recordDeletion } from "../../lib/deleted-worlds";
import { requireScope, respond } from "../../lib/http";
import { deleteWorld } from "@wazootech/worlds-client";
import { worldsAdminClient, worldsApiError } from "../../lib/worlds-client";
import {
  ErrorResponseSchema,
  WorldSingleSchema,
  worldIdParam,
  emailQuery,
} from "../../lib/schemas";
import {
  currentUser,
  notFound,
  syncedWorldForUser,
  worldBusy,
  worldForUser,
  worldResource,
  type WorldRow,
} from "./shared";

/** How long worlds-api keeps a deleted world. */
const GRACE_MS = 30 * 24 * 60 * 60 * 1000;

const deleteRoute = createRoute({
  method: "delete",
  path: "/v1/worlds/{worldId}",
  tags: ["Worlds"],
  operationId: "deleteWorld",
  summary: "Delete world",
  "x-mint": { metadata: { title: "Delete world" } },
  security: [{ bearerPlatformToken: [] }],
  request: { params: worldIdParam, query: emailQuery },
  responses: {
    200: {
      description: "Deleted World",
      content: { "application/json": { schema: WorldSingleSchema } },
    },
    409: {
      description:
        "Another request is restoring or changing the World (code WORLD_BUSY). Try again in a few minutes.",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    404: {
      description: "Not found",
      content: {
        "application/json": {
          schema: z.object({
            error: z.object({ code: z.string(), message: z.string() }),
          }),
        },
      },
    },
  },
});

export function registerDeleteWorld(app: OpenAPIHono<AppEnv>) {
  app.openapi(deleteRoute, async (c) => {
    requireScope(c, "worlds.write");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const worldId = c.req.param("worldId");
    const existing = await worldForUser(c, user.uid, worldId);
    if (!existing) return notFound(c);
    // Else the restore could end after the delete.
    if (isRestoring(existing)) throw worldBusy();

    if (existing.world_id) {
      const res = await deleteWorld({
        client: worldsAdminClient(c.env),
        path: { worldId: existing.world_id },
      });
      if (res.error && res.response?.status !== 404) {
        return respond(
          c,
          {
            error: {
              code: "WORLD_DELETE_FAILED",
              message: worldsApiError(res),
            },
          },
          502,
        );
      }
    }

    // worlds-api has the dates, also when the world was deleted there before.
    const current = await syncedWorldForUser(c, user.uid, existing.world_id);
    if (current && current.state !== "deleted") {
      // It doesn't know the world, or didn't answer. Its own dates come later.
      await recordDeletion(c.env, user.uid, existing, {
        deleteTime: now(),
        expireTime: new Date(Date.now() + GRACE_MS).toISOString(),
      });
    }
    const row = await first<WorldRow>(
      db(c.env)
        .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
        .bind(user.uid, existing.world_id),
    );
    // A restore or another change came between. A new try finds out which.
    if (row && row.state !== "deleted") throw worldBusy();
    return respond(c, { world: row ? worldResource(row) : null });
  });
}
