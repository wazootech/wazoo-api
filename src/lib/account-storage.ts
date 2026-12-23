import { z } from "@hono/zod-openapi";
import type { Bindings } from "../env";
import { worldsAdminClient } from "./worlds-client";

/**
 * What a new account can store in all its worlds together: two full worlds.
 * worlds-api counts a deleted world for 30 days, until it erases the data. So
 * someone can delete a full world and fill another one, but not without end.
 * Worlds in a user's own Cloudflare account do not count.
 */
export const NEW_ACCOUNT_STORAGE_BYTES = 60_000_000;

/** The answer has a total, or null when a person cleared it. */
const StorageLimitSchema = z.object({ totalBytes: z.number().nullable() });

/**
 * limitAccountStorage makes sure that worlds-api limits what an account stores.
 * worlds-api keeps a limit that was chosen before, also when it was cleared:
 * only there can this be checked and set in one step. False when that is not
 * certain; then create no world for the account.
 */
export async function limitAccountStorage(
  env: Bindings,
  userUid: string,
): Promise<boolean> {
  try {
    const answer = await worldsAdminClient(env).put({
      url: `/admin/namespaces/${encodeURIComponent(userUid)}/storage-limit`,
      // The client sends the admin key only to calls that say they need it.
      security: [{ scheme: "bearer", type: "http" }],
      headers: { "content-type": "application/json" },
      body: { totalBytes: NEW_ACCOUNT_STORAGE_BYTES, keepTotal: true },
    });
    if (StorageLimitSchema.safeParse(answer.data).success) return true;
    console.error("worlds-api did not set the storage limit of an account", {
      status: answer.response?.status,
    });
  } catch (error) {
    console.error("setting the storage limit of an account failed", { error });
  }
  return false;
}
