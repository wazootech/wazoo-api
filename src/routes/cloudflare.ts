import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { requireScope, respond } from "../lib/http";
import {
  disconnectRoute,
  finishSignInRoute,
  getConnectionRoute,
  recheckRoute,
  startEmptyRoute,
  startSignInRoute,
} from "./cloudflare/routes";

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

/** The calling user. Admin tokens have no Cloudflare account to connect. */
function requireUser(c: Context<AppEnv>, access: "read" | "write"): string {
  if (access === "read") requireScope(c, "users.read");
  else requireWriteScope(c);
  const { userUid } = c.get("auth");
  if (!userUid) {
    throw new HTTPException(401, {
      message: "A Cloudflare connection requires a user token",
    });
  }
  return userUid;
}

const notAvailable = (c: Context<AppEnv>) =>
  respond(
    c,
    {
      error: {
        code: "CLOUDFLARE_NOT_AVAILABLE",
        message: "Connecting a Cloudflare account is not available yet.",
      },
    },
    503,
  );

/** registerCloudflareRoutes adds the endpoints of a user's own Cloudflare account. */
export function registerCloudflareRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(getConnectionRoute, (c) => {
    requireUser(c, "read");
    return notAvailable(c);
  });
  for (const route of [
    startSignInRoute,
    finishSignInRoute,
    recheckRoute,
    startEmptyRoute,
    disconnectRoute,
  ]) {
    app.openapi(route, (c) => {
      requireUser(c, "write");
      return notAvailable(c);
    });
  }
}
