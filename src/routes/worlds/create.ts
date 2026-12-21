import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { recordAdminAudit } from "../../lib/audit";
import { db, now } from "../../lib/db";
import { isAdmin, requireScope, respond } from "../../lib/http";
import { privateBetaQuota, quotaError, quotaStatus } from "../../lib/quota";
import { applyBudget } from "./apply-budget";
import {
  createApiKey,
  createWorld,
  deleteApiKey,
} from "@wazootech/worlds-client";
import {
  worldsAdminClient,
  worldsApiError,
  worldsApiErrorDetail,
} from "../../lib/worlds-client";
import {
  type CreateWorldBodySchema,
  worldId as worldIdSchema,
} from "../../lib/schemas";
import { insertWorldRow } from "./insert";
import { rollbackProvisioning } from "./rollback";
import { INTERNAL_WORLD_KEY_TTL_SECONDS } from "../../lib/world-token-policy";
import { createRouteDef } from "./create-route";
import { currentUser, worldResource, worldForUser } from "./shared";

export function registerCreateWorld(app: OpenAPIHono<AppEnv>) {
  app.openapi(createRouteDef, (c) => provisionWorld(c, c.req.valid("json")));
}

/** provisionWorld enforces the same scopes and quotas for HTTP and MCP. */
export async function provisionWorld(
  c: Context<AppEnv>,
  body: z.output<typeof CreateWorldBodySchema>,
  initialize?: (worldId: string, provisioningToken: string) => Promise<void>,
) {
  requireScope(c, "worlds.write");
  const user = await currentUser(c, body.ownerEmail, body.email);
  const quota = await quotaStatus(c, user.uid);
  if (!isAdmin(c) && quota.state === "THROTTLED") {
    return quotaError(c, "User has reached the alpha World limit", quota);
  }

  const database = db(c.env);

  const client = worldsAdminClient(c.env);

  // Mint a namespace-scoped worlds-api key so tenancy is derived from auth
  // (the key's namespace), never from a request body field.
  const provisioningGrant = {
    namespace: user.uid,
    name: "wazoo-api world provisioning",
    scopes: ["data:write" as const],
    ttlSeconds: INTERNAL_WORLD_KEY_TTL_SECONDS,
  };
  const keyRes = await createApiKey({ client, body: provisioningGrant });
  if (keyRes.error) return provisioningError(c, worldsApiError(keyRes));
  const mintedKey = keyRes.data;

  try {
    await applyBudget(c, user.uid);
    // The create body is flat and matches the worlds-api data plane. `region`
    // is control-plane-only: it is stored here and never forwarded.
    const world = {
      displayName: body.displayName,
      region: body.region,
      now: now(),
    };

    const res = await createWorld({
      client,
      auth: mintedKey.token,
      body: {
        displayName: world.displayName,
        ...(initialize && { provenance: true }),
      },
    });
    if (res.error)
      return provisioningError(c, worldsApiErrorDetail(res).message);
    const parsedWorld = z
      .object({ id: worldIdSchema })
      .passthrough()
      .safeParse(res.data as unknown);
    if (!parsedWorld.success)
      return provisioningError(
        c,
        "worlds-api did not return a canonical world ID",
      );
    const canonicalWorldId = parsedWorld.data.id;

    if (initialize) {
      try {
        await initialize(canonicalWorldId, mintedKey.token);
      } catch (error) {
        await rollbackProvisioning(c.env, canonicalWorldId, undefined);
        throw error;
      }
    }
    // The count above is only a fast path. This conditional insert is the
    // atomic gate: it re-counts inside the same statement (wazoo-api#150).
    const inserted = await insertWorldRow(database, {
      worldId: canonicalWorldId,
      userUid: user.uid,
      displayName: world.displayName,
      region: world.region,
      now: world.now,
      maxWorlds: isAdmin(c) ? undefined : privateBetaQuota.maxWorlds,
    });
    if (!inserted) {
      await rollbackProvisioning(
        c.env,
        canonicalWorldId,
        initialize ? undefined : mintedKey.uid,
      );
      return quotaError(
        c,
        "User has reached the alpha World limit",
        await quotaStatus(c, user.uid),
      );
    }

    if (isAdmin(c) && quota.state !== "OK" && quota.state !== "WARN") {
      await recordAdminAudit(c, {
        action: "worlds.create_quota_bypass",
        targetResourceName: `users/${user.uid}/worlds/${canonicalWorldId}`,
      });
    }

    const row = await worldForUser(c, user.uid, canonicalWorldId);
    return respond(c, { world: row ? worldResource(row) : null }, 201);
  } finally {
    if (initialize) {
      await deleteApiKey({ client, path: { keyId: mintedKey.uid } }).catch(
        () => undefined,
      );
    }
  }
}

function provisioningError(c: Context<AppEnv>, message: string) {
  return respond(
    c,
    { error: { code: "WORLD_PROVISIONING_FAILED", message } },
    502,
  );
}
