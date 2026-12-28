import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { db } from "@/lib/db";
import { respond } from "@/lib/http";
import { deleteWorkosUser, findWorkosUser } from "@/lib/workos-users";

function refuse(c: Context<AppEnv>, step: string, message: string): Response {
  console.error(`account deletion blocked: ${step}`);
  return respond(c, { error: { code: "SIGN_IN_DELETE_FAILED", message } }, 502);
}

/**
 * findSignInRecord looks up the person's user at WorkOS, before anything is
 * deleted: if WorkOS is down or its answer is unclear, the account stays whole.
 * Returns the ID, null when WorkOS has no such user, or the refusal.
 */
export async function findSignInRecord(
  c: Context<AppEnv>,
  userUid: string,
): Promise<{ id: string | null } | Response> {
  const user = await db(c.env)
    .prepare("SELECT email FROM users WHERE uid = ?")
    .bind(userUid)
    .first<{ email: string }>();
  // Another request finished the deletion.
  if (!user) return { id: null };
  const found = await findWorkosUser(c.env, user.email);
  if (found.ok) {
    // Many of these mean that the key is for another WorkOS environment.
    if (!found.id)
      console.warn("account deletion: WorkOS has no user with this email");
    return { id: found.id };
  }
  return refuse(
    c,
    `could not find the WorkOS user (${found.reason})`,
    "Could not check your sign-in record, so this attempt deleted nothing. Please try again in a few minutes. If it keeps failing, contact us at https://wazoo.dev/meet.",
  );
}

/**
 * deleteSignInRecord deletes that user at WorkOS. Returns the refusal when it
 * failed, and null otherwise.
 */
export async function deleteSignInRecord(
  c: Context<AppEnv>,
  userUid: string,
  id: string | null,
): Promise<Response | null> {
  if (!id) return null;
  // Another request may have finished the deletion since the lookup. The person
  // can then have a new account, whose WorkOS user is not ours to delete.
  const account = await db(c.env)
    .prepare("SELECT uid FROM users WHERE uid = ?")
    .bind(userUid)
    .first<{ uid: string }>();
  if (!account) return null;

  const deleted = await deleteWorkosUser(c.env, id);
  if (deleted.ok) return null;
  return refuse(
    c,
    `could not delete the WorkOS user (${deleted.reason})`,
    "Your worlds were marked for deletion and any subscription was canceled, but we could not confirm that your sign-in record was deleted, so your account still exists. Please try again in a few minutes. If it keeps failing, contact us at https://wazoo.dev/meet.",
  );
}
