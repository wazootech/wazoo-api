import { PLAN_LIMITS } from "./plan-limits";

/** ERRORS has the HTTP status and message of each error that a user can see. */
export const ERRORS = {
  CLOUDFLARE_NOT_AVAILABLE: [
    503,
    "Connecting Cloudflare is not available right now.",
  ],
  CLOUDFLARE_SIGN_IN_INVALID: [
    400,
    "This Cloudflare sign-in expired or was already used. Start again.",
  ],
  CLOUDFLARE_SIGN_IN_FAILED: [
    502,
    "Cloudflare did not complete the sign-in. Please try again.",
  ],
  CLOUDFLARE_PERMISSION_MISSING: [
    409,
    "Wazoo needs access to D1 and Workers. Sign in again and allow both.",
  ],
  CLOUDFLARE_NO_ACCOUNT: [
    409,
    "The sign-in gave access to no Cloudflare account. Sign in again and choose one.",
  ],
  CLOUDFLARE_ACCOUNT_CHOICE_NEEDED: [
    409,
    "Choose which Cloudflare account to use, then sign in again.",
  ],
  CLOUDFLARE_SETUP_RUNNING: [
    409,
    "A setup is still running. It ends within 2 minutes.",
  ],
  CLOUDFLARE_ACCOUNT_MISMATCH: [
    409,
    "Your worlds are stored in the Cloudflare account that was connected before. Sign in with that one.",
  ],
  CLOUDFLARE_DISCONNECT_FIRST: [
    409,
    "Another Cloudflare account is connected. Disconnect it first.",
  ],
  CLOUDFLARE_SUBDOMAIN_MISSING: [
    409,
    "This Cloudflare account has no workers.dev address yet. Open Workers in the Cloudflare dashboard once, then try again.",
  ],
  CLOUDFLARE_LIMIT_REACHED: [
    409,
    "The Cloudflare plan allows no more databases, indexes or Workers. Remove one or upgrade, then try again.",
  ],
  CLOUDFLARE_NAME_TAKEN: [
    409,
    "The Cloudflare account has something with our name that Wazoo does not recognize, so nothing was changed. Do not delete it: it may hold your worlds.",
  ],
  CLOUDFLARE_SETUP_FAILED: [
    502,
    "Cloudflare did not complete the setup. Please try again.",
  ],
  CLOUDFLARE_SETUP_INTERRUPTED: [
    502,
    "The setup was cut off. Sign in to Cloudflare again to continue it.",
  ],
  CLOUDFLARE_DATABASE_LOST: [
    409,
    "The Wazoo database was deleted or emptied in Cloudflare. Restore it there, under any name, then connect Cloudflare again. A deleted one can be restored within 7 days after it was deleted. If you start empty instead, you give up its worlds for good.",
  ],
  CLOUDFLARE_DATABASE_MISMATCH: [
    502,
    "The database in Cloudflare is an old copy, or belongs to another Wazoo connection. Restore its newest state in Cloudflare, then check again.",
  ],
  CLOUDFLARE_WORKER_UNREACHABLE: [
    502,
    "The Wazoo Worker in Cloudflare does not answer. A new one can take a few minutes.",
  ],
  CLOUDFLARE_WORKER_REFUSED: [
    502,
    "The Wazoo Worker in Cloudflare does not accept our key. Sign in again to update it.",
  ],
  CLOUDFLARE_WORKER_OUTDATED: [
    502,
    "The Wazoo Worker in Cloudflare is out of date. Sign in again to update it.",
  ],
  ...PLAN_LIMITS,
  CLOUDFLARE_CHECK_FAILED: [
    502,
    "Wazoo could not check the connection to Cloudflare. Please try again later.",
  ],
  CLOUDFLARE_DATABASE_CHANGED: [
    409,
    "The Wazoo database in Cloudflare has something that Wazoo did not create. Remove it or restore the database, then check again.",
  ],
  CLOUDFLARE_SIGN_IN_NEEDED: [
    409,
    "Wazoo has no working connection to this Cloudflare account. Sign in to Cloudflare again.",
  ],
  CLOUDFLARE_LOOK_NEEDED: [
    409,
    "Connect Cloudflare again first, so that Wazoo can look for the old database once more. Then start empty within 15 minutes.",
  ],
  CLOUDFLARE_DATABASE_NOT_LOST: [
    409,
    "There is no new, empty database to start with. If you deleted the old one, connect again first.",
  ],
  CLOUDFLARE_START_EMPTY_UNFINISHED: [
    502,
    "Some lost worlds may still be listed. Wazoo removes them within a few hours, and you don't have to do anything.",
  ],
  CLOUDFLARE_LOST_WORLDS_CHANGED: [
    409,
    "The number of lost worlds changed. Check it and confirm again.",
  ],
  WORLDS_UNAVAILABLE: [
    502,
    "Wazoo's data service did not answer. Please try again.",
  ],
} as const;
