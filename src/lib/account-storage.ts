import { z } from "@hono/zod-openapi";
import type { Bindings } from "../env";
import { worldsAdminClient } from "./worlds-client";

/**
 * What a new account can store in all its worlds together: two full worlds.
 * worlds-api counts a deleted world for 30 days, until it erases the data. So
 * someone can delete a full world and fill another one, but not without end.
 */
export const NEW_ACCOUNT_STORAGE_BYTES = 60_000_000;

const StorageLimitSchema = z.object({ totalBytes: z.number().nullable() });

/**
 * limitAccountStorage makes sure that worlds-api limits what an account stores,
 * and keeps a limit that was set before, such as a higher one a person agreed
 * to. False when that is not certain; then create no world for the account.
 */
export async function limitAccountStorage(
  env: Bindings,
  userUid: string,
): Promise<boolean> {
  const client = worldsAdminClient(env);
  const url = `/admin/namespaces/${encodeURIComponent(userUid)}/storage-limit`;
  const totalOf = (answer: { data?: unknown }) =>
    StorageLimitSchema.safeParse(answer.data).data?.totalBytes;
  try {
    const current = totalOf(await client.get({ url }));
    if (current !== undefined && current !== null) return true;
    const stored = await client.put({
      url,
      body: { totalBytes: NEW_ACCOUNT_STORAGE_BYTES },
      headers: { "content-type": "application/json" },
    });
    return totalOf(stored) === NEW_ACCOUNT_STORAGE_BYTES;
  } catch (error) {
    console.error("setting the storage limit of an account failed", { error });
    return false;
  }
}
