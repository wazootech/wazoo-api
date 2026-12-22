import { isAdmin } from "@/lib/http";
import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { HTTPException } from "hono/http-exception";

export const DELETION_TOKEN_TTL_MS = 15 * 60 * 1000;

export interface UserRow extends Record<string, unknown> {
  uid: string;
  email: string;
  display_name: string | null;
  state: string;
  create_time: string;
  /** Null for accounts from before the question; absent before the migration. */
  country?: string | null;
  country_given_at?: string | null;
}

/** ExportedUserRow is the whole account, as the privacy policy says we keep it. */
export interface ExportedUserRow extends UserRow {
  age_confirmed_at: string | null;
  plan: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
}

export function userResource(row: UserRow) {
  return {
    uid: row.uid,
    email: row.email,
    displayName: row.display_name,
    state: "ACTIVE",
    createTime: row.create_time,
  };
}

/** Ensures the token belongs to a user (not an env/admin token) and returns it. */
export function requireUserToken(c: Context<AppEnv>): { userUid: string } {
  const auth = c.get("auth");
  if (isAdmin(c) || !auth.userUid) {
    throw new HTTPException(401, {
      message: "Account deletion and data export require a user token",
    });
  }
  return { userUid: auth.userUid };
}
