import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { syncPlanBudget, userPlan } from "../../lib/plans";

/** applyBudget synchronizes the plan when provisioning a world. */
export async function applyBudget(c: Context<AppEnv>, uid: string) {
  // Apply the user's plan budget in the data plane (idempotent). A failure
  // must not block world creation: the PUT /v1/admin/users/{uid}/plan call
  // repeats the sync, and worlds-api falls back to its default budget.
  const budgetSync = await syncPlanBudget(
    c.env,
    uid,
    await userPlan(c.env, uid),
  );
  if (!budgetSync.ok) {
    console.warn("plan budget sync failed at world creation", {
      detail: budgetSync.detail,
    });
  }
}
