import type { Context } from "hono";
import type { AppEnv } from "../env";
import { all, db, first } from "./db";
import { respond } from "./http";
import { maxWorldsOf } from "./world-limit";

export type QuotaStatus = {
  state: "OK" | "WARN" | "THROTTLED" | "SUSPENDED";
  reason?: string;
  usagePercent?: number;
  /** How many worlds the account can have. */
  limitQuantity?: number;
};

export async function activeWorldCount(
  c: Context<AppEnv>,
  userUid: string,
): Promise<number> {
  const row = await first<{ count: number }>(
    db(c.env)
      .prepare(
        "SELECT COUNT(*) AS count FROM worlds WHERE user_uid = ? AND state != 'deleted'",
      )
      .bind(userUid),
  );
  return row?.count ?? 0;
}

/** quotaStatus says how close an account is to the number of worlds it can have. */
export async function quotaStatus(
  c: Context<AppEnv>,
  userUid: string,
): Promise<QuotaStatus & { limitQuantity: number }> {
  const limitQuantity = await maxWorldsOf(c, userUid);
  const count = await activeWorldCount(c, userUid);
  const usagePercent = Math.min(100, usagePercentOf(count, limitQuantity));
  if (count >= limitQuantity) {
    return {
      state: "THROTTLED",
      reason: "MAX_WORLDS_EXCEEDED",
      usagePercent,
      limitQuantity,
    };
  }
  if (usagePercent >= 80) {
    return {
      state: "WARN",
      reason: "MAX_WORLDS_80_PERCENT",
      usagePercent,
      limitQuantity,
    };
  }
  return { state: "OK", usagePercent, limitQuantity };
}

/** worldLimitError refuses one more world, saying what makes room for it. */
export function worldLimitError(c: Context<AppEnv>, quota: QuotaStatus) {
  const message =
    quota.limitQuantity === 1
      ? "Your account can have 1 World. Delete it to make room for another."
      : `Your account can have ${quota.limitQuantity} Worlds. Delete one to make room for another.`;
  return quotaError(c, message, {
    ...quota,
    state: "THROTTLED",
    reason: "MAX_WORLDS_EXCEEDED",
  });
}

export function quotaError(
  c: Context<AppEnv>,
  message: string,
  quota: QuotaStatus,
) {
  return respond(
    c,
    { error: { code: "RESOURCE_EXHAUSTED", message }, quota },
    429,
  );
}

import {
  summarizeLimits,
  usagePercentOf,
  type QuotaSummary,
} from "./quota-summary";
export {
  summarizeLimits,
  type LimitSummary,
  type QuotaSummary,
} from "./quota-summary";
/**
 * Per-metric quota summary for a single world (used by the usage endpoint).
 * `totals` is all recorded usage per metric, whatever range the caller shows:
 * recording usage checks a limit against all of it.
 */
export async function worldUsageQuota(
  c: Context<AppEnv>,
  worldId: string,
  totals: Array<{ metric: string; quantity: number }>,
): Promise<QuotaSummary> {
  const limitRows = await all<{ metric: string; limit_quantity: number }>(
    db(c.env)
      .prepare(
        "SELECT metric, limit_quantity FROM world_limits WHERE world_id = ? ORDER BY metric",
      )
      .bind(worldId),
  );
  const totalByMetric = new Map(
    totals.map((total) => [total.metric, total.quantity]),
  );
  return summarizeLimits(
    limitRows.map((limit) => ({
      metric: limit.metric,
      quantity: totalByMetric.get(limit.metric) ?? 0,
      limitQuantity: limit.limit_quantity,
      usagePercent: usagePercentOf(
        totalByMetric.get(limit.metric) ?? 0,
        limit.limit_quantity,
      ),
    })),
  );
}

/**
 * Quota summary for billing: the account's active worlds against the number it
 * can have, plus the limits of this world. The state leaves out an account limit
 * of one world, because everyone who uses it would be at 100% all the time.
 */
export async function worldBillingQuota(
  c: Context<AppEnv>,
  userUid: string,
  worldId: string,
  totals: Array<{ metric: string; quantity: number }>,
): Promise<QuotaSummary> {
  const active = await activeWorldCount(c, userUid);
  const limitQuantity = await maxWorldsOf(c, userUid);
  const perWorld = await worldUsageQuota(c, worldId, totals);
  const limits = [
    {
      metric: "MAX_WORLDS",
      quantity: active,
      limitQuantity,
      usagePercent: usagePercentOf(active, limitQuantity),
    },
    ...perWorld.limits,
  ];
  return limitQuantity === 1
    ? { ...perWorld, limits }
    : summarizeLimits(limits);
}
