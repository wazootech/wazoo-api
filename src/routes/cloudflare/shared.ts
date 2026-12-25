import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../../env";
import { recordAdminAudit } from "../../lib/audit";
import {
  ConnectError,
  connectErrorResponse,
} from "../../lib/cloudflare/errors";
import type { Caller } from "../../lib/cloudflare/sign-ins";
import { requireScope, respond } from "../../lib/http";
import type { CloudflareConnection } from "./schemas";

/** audit records a change of a user's connection. */
export const audit = (c: Context<AppEnv>, action: string, userUid: string) =>
  recordAdminAudit(c, { action, targetResourceName: `users/${userUid}` });

/**
 * Changes need their own scope. Sessions from before it existed lack it, so the
 * answer tells the console to start a new session.
 */
function requireWriteScope(c: Context<AppEnv>): void {
  const { scope, userUid } = c.get("auth");
  if (!userUid || scope.split(/\s+/).includes("cloudflare.write")) return;
  throw new HTTPException(403, {
    message: "Sign in to Wazoo again to change your Cloudflare connection.",
    cause: "CLOUDFLARE_SESSION_REQUIRED",
  });
}

/** requireUser returns the calling user. Admin tokens have no Cloudflare account to connect. */
export function requireUser(
  c: Context<AppEnv>,
  access: "read" | "write",
): Caller {
  if (access === "read") requireScope(c, "users.read");
  else requireWriteScope(c);
  const { userUid, tokenId } = c.get("auth");
  if (!userUid) {
    throw new HTTPException(401, {
      message: "A Cloudflare connection requires a user token",
    });
  }
  return { userUid, tokenId };
}

/** notAvailable is the answer while connecting is not turned on. */
export const notAvailable = (c: Context<AppEnv>) =>
  connectErrorResponse(c, new ConnectError("CLOUDFLARE_NOT_AVAILABLE"));

/** attempt answers with the connection, or with the reason why it failed. */
export async function attempt(
  c: Context<AppEnv>,
  work: () => Promise<CloudflareConnection>,
) {
  try {
    return respond(c, { connection: await work() });
  } catch (error) {
    if (error instanceof ConnectError) return connectErrorResponse(c, error);
    throw error;
  }
}
