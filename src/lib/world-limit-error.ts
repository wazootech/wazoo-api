import type { Context } from "hono";
import type { AppEnv } from "../env";
import { quotaError, type QuotaStatus } from "./quota";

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
