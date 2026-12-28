import { HTTPException } from "hono/http-exception";
import { z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { recordAdminAudit } from "../../lib/audit";
import { db, first, now } from "../../lib/db";
import { isAdmin, requireScope, respond } from "../../lib/http";
import { limitAccountStorage } from "../../lib/account-storage";
import { quotaStatus } from "../../lib/quota";
import { worldLimitError } from "../../lib/world-limit-error";
import { isNewAccount, maxWorldsOf } from "../../lib/world-limit";
import { syncPlanBudget, userPlan } from "../../lib/plans";
import { createApiKey, createWorld } from "@wazootech/worlds-client";
import { worldsAdminClient, worldsApiError } from "../../lib/worlds-client";
import { worldId as worldIdSchema } from "../../lib/schemas";
import { readStorageId } from "../../lib/storage-id";
import { storageLocationOf } from "../../lib/storage-location";
import { provisioningError } from "../../lib/world-provisioning-error";
import { insertWorldRow } from "./insert";
import { rollbackProvisioning, revokeProvisioningKey } from "./rollback";
import { INTERNAL_WORLD_KEY_TTL_SECONDS } from "../../lib/world-token-policy";
import { createRouteDef } from "./create-route";
import { currentUser, worldResource, type WorldRow } from "./shared";

export function registerCreateWorld(app: OpenAPIHono<AppEnv>) {
  app.openapi(createRouteDef, async (c) => {
    requireScope(c, "worlds.write");
    const failed = (message: string) =>
      respond(
        c,
        { error: { code: "WORLD_PROVISIONING_FAILED", message } },
        502,
      );
    const body = c.req.valid("json");
    const user = await currentUser(c, body.ownerEmail, body.email);
    if (user.state === "deleting")
      throw new HTTPException(409, { message: "Account deletion in progress" });
    const quota = await quotaStatus(c, user.uid);
    if (!isAdmin(c) && quota.state === "THROTTLED") {
      return worldLimitError(c, quota, user.uid);
    }

    // Without this limit, someone could fill and delete worlds without end. So
    // no world is created when it can't be set.
    if (
      !isAdmin(c) &&
      (await isNewAccount(c.env, user.uid)) &&
      !(await limitAccountStorage(c.env, user.uid))
    ) {
      return failed("Your World was not created. Try again in a moment.");
    }

    const database = db(c.env);

    const client = worldsAdminClient(c.env);

    // Apply the user's plan budget in the data plane (idempotent). A failure
    // must not block world creation: the PUT /v1/admin/users/{uid}/plan call
    // repeats the sync, and worlds-api falls back to its default budget.
    const budgetSync = await syncPlanBudget(
      c.env,
      user.uid,
      await userPlan(c.env, user.uid),
    );
    if (!budgetSync.ok) {
      console.warn("plan budget sync failed at world creation", {
        detail: budgetSync.detail,
      });
    }

    // The create body is flat and matches the worlds-api data plane. `region`
    // is control-plane-only: it is stored here and never forwarded.
    const world = {
      displayName: body.displayName,
      region: body.region,
      now: now(),
    };

    // Mint a namespace-scoped worlds-api key so tenancy is derived from auth
    // (the key's namespace), never from a request body field.
    const provisioningGrant = {
      namespace: user.uid,
      name: "wazoo-api world provisioning",
      scopes: ["data:write" as const],
      ttlSeconds: INTERNAL_WORLD_KEY_TTL_SECONDS,
    };
    const keyRes = await createApiKey({ client, body: provisioningGrant });
    if (keyRes.error) return failed(worldsApiError(keyRes));
    const mintedKey = keyRes.data;

    let res;
    try {
      res = await createWorld({
        client,
        auth: mintedKey.token,
        // Without provenance, the data plane's default applies.
        body: { displayName: world.displayName, provenance: body.provenance },
      });
    } finally {
      if (mintedKey.uid) await revokeProvisioningKey(c.env, mintedKey.uid);
    }
    if (res.error) return provisioningError(c, res);
    const parsedWorld = z
      .object({ id: worldIdSchema })
      .passthrough()
      .safeParse(res.data as unknown);
    if (!parsedWorld.success)
      return failed("worlds-api did not return a canonical world ID");
    const canonicalWorldId = parsedWorld.data.id;

    const storageLocation = storageLocationOf(parsedWorld.data.storageLocation);
    const storageId =
      storageLocation === "CLOUDFLARE"
        ? await readStorageId(c.env, canonicalWorldId)
        : undefined;

    // The count above is only a fast path. This conditional insert is the
    // atomic gate: it re-counts inside the same statement (wazoo-api#150).
    const inserted = await insertWorldRow(database, {
      worldId: canonicalWorldId,
      userUid: user.uid,
      displayName: world.displayName,
      region: world.region,
      storageLocation,
      storageId,
      now: world.now,
      maxWorlds: isAdmin(c) ? undefined : await maxWorldsOf(c, user.uid),
    });
    if (!inserted) {
      await rollbackProvisioning(c.env, canonicalWorldId);
      const active = await database
        .prepare("SELECT uid FROM users WHERE uid = ? AND state != 'deleting'")
        .bind(user.uid)
        .first();
      if (!active)
        throw new HTTPException(409, {
          message: "Account deletion in progress",
        });
      return worldLimitError(
        c,
        await quotaStatus(c, user.uid, storageLocation ?? "WAZOO"),
        user.uid,
      );
    }

    if (isAdmin(c) && quota.state !== "OK" && quota.state !== "WARN") {
      await recordAdminAudit(c, {
        action: "worlds.create_quota_bypass",
        targetResourceName: `users/${user.uid}/worlds/${canonicalWorldId}`,
      });
    }

    const row = await first<WorldRow>(
      database
        .prepare("SELECT * FROM worlds WHERE user_uid = ? AND world_id = ?")
        .bind(user.uid, canonicalWorldId),
    );
    return respond(c, { world: row ? worldResource(row) : null }, 201);
  });
}
