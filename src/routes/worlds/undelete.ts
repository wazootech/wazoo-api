import { createRoute, z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { db, first, now } from "../../lib/db";
import { isAdmin, requireScope, respond } from "../../lib/http";
import {
  holdPlatformSuspension,
  requireNoPlatformSuspension,
} from "../../lib/platform-suspension";
import { quotaStatus, worldLimitError } from "../../lib/quota";
import { storageLocationOf } from "../../lib/storage-location";
import { maxWorldsOf } from "../../lib/world-limit";
import {
  DatabaseUnavailableSchema,
  ErrorResponseSchema,
  WorldSingleSchema,
  worldIdParam,
  emailQuery,
} from "../../lib/schemas";
import { claimRestore, releaseRestore, restoreInWorldsApi } from "./restore";
import { respondRefusal } from "./restore-refusal";
import {
  currentUser,
  notFound,
  worldForUser,
  worldResource,
  type WorldRow,
} from "./shared";

const undeleteRoute = createRoute({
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
        "The World can't be restored as things are now (code WORLD_RESTORE_BLOCKED). The message says why.",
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

export function registerUndeleteWorld(app: OpenAPIHono<AppEnv>) {
  app.openapi(undeleteRoute, async (c) => {
    requireScope(c, "worlds.write");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const worldId = c.req.param("worldId");
    const existing = await worldForUser(c, user.uid, worldId);
    if (!existing) return notFound(c);
    const notDeleted = () =>
      respond(
        c,
        {
          error: {
            code: "FAILED_PRECONDITION",
            message: "World is not deleted",
          },
        },
        400,
      );
    const restore = async () => {
      const result = await restoreInWorldsApi(c.env, existing.world_id);
      await holdPlatformSuspension(c, existing);
      return result;
    };
    if (existing.state !== "deleted") {
      // It may be deleted in worlds-api only, with its own key. Here it is
      // active and has a place, so restoring it takes no other one.
      if (existing.state !== "active") return notDeleted();
      const result = await restore();
      if (result === "active") return notDeleted();
      return result === "restored"
        ? respond(c, { world: worldResource(existing) })
        : respondRefusal(c, result);
    }
    if (
      existing.expire_time &&
      new Date(existing.expire_time).getTime() <= Date.now()
    ) {
      return respond(
        c,
        {
          error: {
            code: "WORLD_RESTORE_EXPIRED",
            message: "World undelete window has expired",
          },
        },
        400,
      );
    }
    requireNoPlatformSuspension(c, existing);
    const database = db(c.env);
    const quota = await quotaStatus(
      c,
      user.uid,
      storageLocationOf(existing.storage_location) ?? "WAZOO",
    );
    const claimedAt = now();
    const claimed = await claimRestore(
      database,
      existing,
      claimedAt,
      isAdmin(c) ? undefined : await maxWorldsOf(c, user.uid),
    );
    if (!claimed) {
      const current = await worldForUser(c, user.uid, worldId);
      if (current) requireNoPlatformSuspension(c, current);
      return current?.state === "deleted"
        ? worldLimitError(c, quota)
        : notDeleted();
    }
    const result = await restore();
    if (typeof result === "object") {
      await releaseRestore(database, existing, claimedAt);
      return respondRefusal(c, result);
    }

    const row = await first<WorldRow>(
      database
        .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
        .bind(user.uid, existing.world_id),
    );
    return respond(c, { world: row ? worldResource(row) : null });
  });
}
