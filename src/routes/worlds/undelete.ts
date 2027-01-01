import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { db, first, now } from "../../lib/db";
import { isAdmin, requireScope, respond } from "../../lib/http";
import { isRestoring } from "../../lib/deleted-worlds";
import {
  holdPlatformSuspension,
  requireNoPlatformSuspension,
} from "../../lib/platform-suspension";
import { quotaStatus } from "../../lib/quota";
import { storageLocationOf } from "../../lib/storage-location";
import { maxWorldsOf } from "../../lib/world-limit";
import { worldLimitError } from "../../lib/world-limit-error";
import {
  claimRestore,
  endRestore,
  holdRestore,
  releaseRestore,
  restoreInWorldsApi,
} from "./restore";
import { respondRefusal } from "./restore-refusal";
import { undeleteRoute } from "./undelete-route";
import {
  currentUser,
  notFound,
  syncedWorldForUser,
  worldBusy,
  worldForUser,
  worldResource,
  type WorldRow,
} from "./shared";

export function registerUndeleteWorld(app: OpenAPIHono<AppEnv>) {
  app.openapi(undeleteRoute, async (c) => {
    requireScope(c, "worlds.write");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const worldId = c.req.param("worldId");
    const database = db(c.env);
    const claimedAt = now();
    let existing = await syncedWorldForUser(c, user.uid, worldId);
    if (existing?.state === "active") {
      // It may be deleted in worlds-api only, if that did not answer just now.
      if (isRestoring(existing)) throw worldBusy();
      if (!(await holdRestore(database, existing, claimedAt))) {
        existing = await worldForUser(c, user.uid, worldId);
        if (existing?.state === "active") throw worldBusy();
      }
    }
    if (!existing) return notFound(c);
    const world = existing;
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
      const result = await restoreInWorldsApi(c.env, world.world_id);
      if (typeof result === "string" || world.state === "active") {
        await endRestore(database, world);
      }
      await holdPlatformSuspension(c, world);
      return result;
    };
    if (existing.state !== "deleted") {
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
    const quota = await quotaStatus(
      c,
      user.uid,
      storageLocationOf(existing.storage_location) ?? "WAZOO",
    );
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
      await endRestore(database, existing);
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
