import type { Context } from "hono";
import type { AppEnv } from "../env";
import { all, db } from "./db";
import { respond } from "./http";
import { MAX_WORLDS, maxWorldsOf } from "./world-limit";
import {
  nextStorageLocation,
  worldCounts,
  type StorageLocation,
} from "./storage-location";

export type QuotaStatus = {
  state: "OK" | "WARN" | "THROTTLED" | "SUSPENDED";
  reason?: string;
  usagePercent?: number;
  /** How many worlds the account can have. */
  limitQuantity?: number;
};

/**
 * worldUse is how many worlds an account has against how many it can have. The
 * limit of the account is about the worlds on our storage, and MAX_WORLDS about
 * all of them. For one more world on our storage, it returns the one that is
 * closer to being reached. For one stored elsewhere, only MAX_WORLDS matters.
 */
async function worldUse(
  c: Context<AppEnv>,
  userUid: string,
  location?: StorageLocation,
) {
  const next = location ?? (await nextStorageLocation(c.env, userUid));
  const { total, ours } = await worldCounts(db(c.env), userUid);
  const use = (quantity: number, limitQuantity: number) => ({
    quantity,
    limitQuantity,
    usagePercent: usagePercentOf(quantity, limitQuantity),
  });
  const all = use(total, MAX_WORLDS);
  if (next === "CLOUDFLARE") return all;
  const stored = use(ours, await maxWorldsOf(c, userUid));
  return stored.usagePercent > all.usagePercent ? stored : all;
}

/**
 * quotaStatus says how close an account is to the number of worlds it can have.
 * It is about a world stored in `location`, by default where the next one goes.
 */
export async function quotaStatus(
  c: Context<AppEnv>,
  userUid: string,
  location?: StorageLocation,
): Promise<QuotaStatus & { limitQuantity: number }> {
  const { quantity, limitQuantity, ...use } = await worldUse(
    c,
    userUid,
    location,
  );
  const usagePercent = Math.min(100, use.usagePercent);
  if (quantity >= limitQuantity) {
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

/** worldLimitMessage says how many worlds an account can have, and what makes room. */
export function worldLimitMessage({ limitQuantity }: QuotaStatus): string {
  return limitQuantity === 1
    ? "Your account can have 1 World. Delete it to make room for another."
    : `Your account can have ${limitQuantity} Worlds. Delete one to make room for another.`;
}

/** worldLimitError refuses one more world, saying what makes room for it. */
export function worldLimitError(c: Context<AppEnv>, quota: QuotaStatus) {
  return quotaError(c, worldLimitMessage(quota), {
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
  const use = await worldUse(c, userUid);
  const perWorld = await worldUsageQuota(c, worldId, totals);
  const limits = [{ metric: "MAX_WORLDS", ...use }, ...perWorld.limits];
  return use.limitQuantity === 1
    ? { ...perWorld, limits }
    : summarizeLimits(limits);
}
