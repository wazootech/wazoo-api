import { revokeWorldKeys } from "../../lib/world-key-revocation";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { db, first, now } from "../../lib/db";
import { recordAdminAudit } from "../../lib/audit";
import { isAdmin, requireScope, respond } from "../../lib/http";
import { requireNoPlatformSuspension } from "../../lib/platform-suspension";
import { updateWorld } from "@wazootech/worlds-client";
import { worldsAdminClient, worldsApiError } from "../../lib/worlds-client";
import {
  currentUser,
  notFound,
  worldForUser,
  worldResource,
  type WorldRow,
} from "./shared";
import { writeWorldState } from "./state-writes";
import { updateRoute } from "./update-route";

export function registerUpdateWorld(app: OpenAPIHono<AppEnv>) {
  app.openapi(updateRoute, async (c) => {
    requireScope(c, "worlds.write");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const existing = await worldForUser(c, user.uid, c.req.param("worldId"));
    if (!existing) return notFound(c);
    const deleted = () =>
      respond(
        c,
        {
          error: {
            code: "FAILED_PRECONDITION",
            message: "World is deleted. Restore it first.",
          },
        },
        400,
      );
    if (existing.state === "deleted") return deleted();

    const body = c.req.valid("json");
    const updateMask = body.updateMask
      .split(",")
      .map((field) => field.trim())
      .filter(Boolean);
    const allowed = new Set(["displayName", "region", "state"]);
    if (updateMask.some((field) => !allowed.has(field))) {
      return respond(
        c,
        {
          error: {
            code: "INVALID_ARGUMENT",
            message: "updateMask contains unknown fields",
          },
        },
        400,
      );
    }
    const patch = body.world;
    const nextState = updateMask.includes("state")
      ? (patch.state?.toUpperCase() ?? null)
      : null;
    if (nextState && nextState !== "ACTIVE" && nextState !== "SUSPENDED") {
      return respond(
        c,
        {
          error: {
            code: "INVALID_ARGUMENT",
            message: "state can only be patched to ACTIVE or SUSPENDED",
          },
        },
        400,
      );
    }

    if (nextState === "ACTIVE") requireNoPlatformSuspension(c, existing);
    const byPlatform = nextState && isAdmin(c);

    // worlds-api enforces the state, so record it here only once it confirms.
    if (nextState) {
      const message = await writeWorldState(
        c.env,
        existing.world_id,
        nextState === "SUSPENDED" ? "SUSPENDED" : "ACTIVE",
      );
      if (message !== null) {
        return respond(
          c,
          { error: { code: "WORLD_UPDATE_FAILED", message } },
          502,
        );
      }
    }

    // A suspended world counts toward the limit, so resuming it takes no place.
    // A deleted one does not, so only restoring it can make it active.
    const { changes } = await db(c.env)
      .prepare(
        "UPDATE worlds SET display_name = COALESCE(?, display_name), region = COALESCE(?, region), state = COALESCE(?, state), suspended_by_platform = COALESCE(?, suspended_by_platform), update_time = ? WHERE user_uid = ? AND world_id = ? AND state != 'deleted'",
      )
      .bind(
        updateMask.includes("displayName") ? (patch.displayName ?? null) : null,
        updateMask.includes("region") ? (patch.region ?? null) : null,
        nextState?.toLowerCase() ?? null,
        byPlatform ? Number(nextState === "SUSPENDED") : null,
        now(),
        user.uid,
        existing.world_id,
      )
      .run();
    if (changes === 0) return deleted();
    if (byPlatform) {
      await recordAdminAudit(c, {
        action: nextState === "ACTIVE" ? "worlds.resume" : "worlds.suspend",
        targetResourceName: `users/${user.uid}/worlds/${existing.world_id}`,
      });
    }

    // Block new grants before listing keys. Repeating SUSPENDED retries a partial sweep.
    if (nextState === "SUSPENDED") {
      await revokeWorldKeys(c.env, user.uid, existing.world_id);
    }

    if (updateMask.includes("displayName") && patch.displayName) {
      if (existing.world_id) {
        const res = await updateWorld({
          client: worldsAdminClient(c.env),
          path: { worldId: existing.world_id },
          body: { displayName: patch.displayName },
        });
        if (res.error) {
          return respond(
            c,
            {
              error: {
                code: "WORLD_UPDATE_FAILED",
                message: worldsApiError(res),
              },
            },
            502,
          );
        }
      }
    }

    const row = await first<WorldRow>(
      db(c.env)
        .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
        .bind(user.uid, existing.world_id),
    );
    return respond(c, { world: row ? worldResource(row) : null });
  });
}
