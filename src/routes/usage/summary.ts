import { createRoute } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { all, db } from "../../lib/db";
import { requireScope, resolveUser, respond } from "../../lib/http";
import { worldUsageQuota } from "../../lib/quota";
import { usageDays } from "../../lib/usage-window";
import {
  mergeTotals,
  readWorldTotals,
  usageUnavailable,
  type MetricTotal,
} from "../../lib/world-usage";
import {
  ErrorResponseSchema,
  worldIdParam,
  usageRangeQuery,
  UsageSummarySchema,
} from "../../lib/schemas";
import {
  resolveWorld,
  usageEventResource,
  usageRange,
  type UsageEventRow,
} from "./shared";

export function registerUsageSummary(app: OpenAPIHono<AppEnv>) {
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/worlds/{worldId}/usage",
      tags: ["Usage"],
      operationId: "getWorldUsage",
      summary: "Get world usage",
      description:
        "`usage.total` has the recorded events per metric, and what the world's data API counted: REQUESTS, SPARQL_RUNS, QUADS_IMPORTED and QUADS_EXPORTED. Without any counted usage in the range, those four are left out. They can be slightly too low, and the newest calls can be missing for about a minute. `quota` compares each limit with all recorded events, whatever the range.",
      "x-mint": { metadata: { title: "Get world usage" } },
      security: [{ bearerPlatformToken: [] }],
      request: { params: worldIdParam, query: usageRangeQuery },
      responses: {
        200: {
          description: "Usage summary",
          content: { "application/json": { schema: UsageSummarySchema } },
        },
        400: {
          description: "`from` or `to` can't be read as a date",
          content: { "application/json": { schema: ErrorResponseSchema } },
        },
        502: {
          description:
            "The world's data API didn't say how much was used (USAGE_UNAVAILABLE). Try again.",
          content: { "application/json": { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      requireScope(c, "usage.read");
      const query = c.req.valid("query");
      const user = await resolveUser(c, query.email ?? undefined);
      const world = await resolveWorld(c, user.uid, c.req.param("worldId"));
      // Only now: the admin key that reads the counts may read any world.
      const days = usageDays(query);
      const counted = days
        ? await readWorldTotals(c.env, world.world_id, days)
        : [];
      if (!counted) return usageUnavailable(c);

      const database = db(c.env);
      const recordedTotals = ({ where, args }: ReturnType<typeof usageRange>) =>
        all<MetricTotal>(
          database
            .prepare(
              `SELECT metric, SUM(quantity) AS quantity FROM usage_events WHERE world_id = ?${where} GROUP BY metric ORDER BY metric`,
            )
            .bind(world.world_id, ...args),
        );
      const range = usageRange(query);
      const recorded = await recordedTotals(range);
      const eventRows = await all<UsageEventRow>(
        database
          .prepare(
            `SELECT uid, metric, quantity, unit, provider_cost_microcents AS providerCostMicrocents, wazoo_markup_microcents AS wazooMarkupMicrocents, estimated_cost_microcents AS estimatedCostMicrocents, billing_source AS billingSource, create_time AS createTime FROM usage_events WHERE world_id = ?${range.where} ORDER BY create_time DESC LIMIT 100`,
          )
          .bind(world.world_id, ...range.args),
      );
      const quota = await worldUsageQuota(
        c,
        world.world_id,
        await recordedTotals(usageRange({})),
      );
      return respond(c, {
        usage: {
          world: `worlds/${world.world_id}`,
          total: mergeTotals(recorded, counted),
          events: eventRows.map(usageEventResource),
        },
        quota,
      });
    },
  );
}
