import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { db } from "@/lib/db";
import { syncDeletedWorlds } from "@/lib/deleted-worlds";
import { requireScope, respond } from "@/lib/http";
import { copiesIn, readConnection } from "@/lib/cloudflare/store";
import { storageLocationOf } from "@/lib/storage-location";
import { readUserDailyCounts, usageUnavailable } from "@/lib/world-usage";
import { connectionOrError } from "./cloudflare";
import { requireUserToken, userResource, type ExportedUserRow } from "./shared";

import { exportRoute } from "./export-route";

/** What we stored about each Cloudflare account, and the copies of our database. */
async function storedForCloudflare(env: AppEnv["Bindings"], userUid: string) {
  const stored = await readConnection(env, userUid);
  const { resources, earlier = [] } = stored ?? {};
  const rows = [...earlier, ...(resources ? [resources] : [])];
  return {
    cloudflareResources: rows.map((row) => ({
      accountId: row.account_id,
      databaseId: row.database_id,
      workerAddress: row.address,
    })),
    // The connection shows them only while they are its problem.
    cloudflareDatabaseCopies: stored ? copiesIn(stored.row) : [],
  };
}

export function registerExportUser(app: OpenAPIHono<AppEnv>) {
  app.openapi(exportRoute, async (c) => {
    requireScope(c, "users.read");
    const { userUid } = requireUserToken(c);
    const database = db(c.env);

    const user = await database
      .prepare("SELECT * FROM users WHERE uid = ?")
      .bind(userUid)
      .first<ExportedUserRow>();
    if (!user) {
      return respond(
        c,
        { error: { code: "NOT_FOUND", message: "User not found" } },
        404,
      );
    }

    await syncDeletedWorlds(c.env, userUid, "all");
    const worlds = await database
      .prepare(
        "SELECT world_id, display_name, state, storage_location, create_time, delete_time FROM worlds WHERE user_uid = ?",
      )
      .bind(userUid)
      .all<{
        world_id: string;
        display_name: string;
        state: string;
        storage_location: string | null;
        create_time: string;
        delete_time: string | null;
      }>();

    const apiTokens = await database
      .prepare(
        "SELECT uid, name, scope, create_time FROM platform_api_tokens WHERE user_uid = ? AND kind != 'ADMIN'",
      )
      .bind(userUid)
      .all<{
        uid: string;
        name: string;
        scope: string;
        create_time: string;
      }>();

    const usageEvents = await database
      .prepare(
        "SELECT metric, quantity, unit, create_time FROM usage_events WHERE user_uid = ?",
      )
      .bind(userUid)
      .all<{
        metric: string;
        quantity: number;
        unit: string;
        create_time: string;
      }>();

    // An export without the counts would look complete, so it fails instead.
    const dailyCounts = await readUserDailyCounts(c.env, userUid);
    if (!dailyCounts) return usageUnavailable(c);

    const cloudflare = await connectionOrError(c, userUid);
    if ("failed" in cloudflare) return cloudflare.failed;

    return respond(c, {
      user: {
        ...userResource(user),
        country: user.country ?? null,
        countryGivenAt: user.country_given_at ?? null,
        ageConfirmedAt: user.age_confirmed_at,
        plan: user.plan,
        stripeCustomerId: user.stripe_customer_id,
        stripeSubscriptionId: user.stripe_subscription_id,
      },
      cloudflareConnection: cloudflare.connection,
      ...(await storedForCloudflare(c.env, userUid)),
      worlds: (worlds.results ?? []).map((w) => ({
        id: w.world_id,
        displayName: w.display_name,
        state: w.state,
        // One without a recorded place is with us.
        storageLocation: storageLocationOf(w.storage_location) ?? "WAZOO",
        createTime: w.create_time,
        deleteTime: w.delete_time,
      })),
      apiTokens: (apiTokens.results ?? []).map((t) => ({
        uid: t.uid,
        name: t.name,
        scope: t.scope,
        createTime: t.create_time,
      })),
      usageEvents: [
        ...(usageEvents.results ?? []).map((e) => ({
          metric: e.metric,
          quantity: e.quantity,
          unit: e.unit,
          createTime: e.create_time,
        })),
        ...dailyCounts.map(({ metric, quantity, day }) => ({
          metric,
          quantity,
          unit: "count",
          createTime: `${day}T00:00:00.000Z`,
        })),
      ],
    });
  });
}
