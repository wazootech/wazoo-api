/**
 * PLAN_LIMITS has the errors for limits of the user's Cloudflare plan. A new
 * sign-in never helps with them, so no message may advise one.
 */
export const PLAN_LIMITS = {
  CLOUDFLARE_DAILY_LIMIT: [
    502,
    "The Cloudflare account used up its free daily requests. They start again at midnight UTC.",
  ],
  CLOUDFLARE_ROWS_READ_LIMIT: [
    502,
    "The Cloudflare account used up its daily limit of database rows read. It starts again at midnight UTC. A paid Workers plan has no daily limit.",
  ],
  CLOUDFLARE_ROWS_WRITTEN_LIMIT: [
    502,
    "The Cloudflare account used up its daily limit of database rows written. It starts again at midnight UTC. A paid Workers plan has no daily limit.",
  ],
  CLOUDFLARE_DATABASE_FULL: [
    502,
    "The Wazoo database in Cloudflare is full. Delete facts you don't need or upgrade the Cloudflare plan, then check again.",
  ],
  CLOUDFLARE_STORAGE_FULL: [
    502,
    "The databases in the Cloudflare account use all the storage of its plan. Delete databases you don't need, but not Wazoo's, or upgrade the plan. Then check again.",
  ],
} as const;
