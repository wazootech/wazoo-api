import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { ConnectError, connectErrorResponse } from "../lib/cloudflare/errors";
import { oauthConfig } from "../lib/cloudflare/oauth";
import { startSignIn, type Caller } from "../lib/cloudflare/sign-ins";
import { requireScope, respond } from "../lib/http";
import { rateLimit } from "../lib/ratelimit";
import {
  disconnectRoute,
  finishSignInRoute,
  getConnectionRoute,
  recheckRoute,
  startEmptyRoute,
  startSignInRoute,
} from "./cloudflare/routes";

const HOUR_MS = 60 * 60 * 1000;
const SIGN_INS_PER_HOUR = 20;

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
function requireUser(c: Context<AppEnv>, access: "read" | "write"): Caller {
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

const notAvailable = (c: Context<AppEnv>) =>
  connectErrorResponse(c, new ConnectError("CLOUDFLARE_NOT_AVAILABLE"));

/** registerCloudflareRoutes adds the endpoints of a user's own Cloudflare account. */
export function registerCloudflareRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(getConnectionRoute, (c) => {
    requireUser(c, "read");
    return notAvailable(c);
  });

  app.openapi(startSignInRoute, async (c) => {
    const caller = requireUser(c, "write");
    const { accountId = null, replaceKey } = c.req.valid("json");
    const config = oauthConfig(c.env);
    if (!config) return notAvailable(c);
    const limitKey = `cloudflare-sign-in:${caller.userUid}`;
    if (await rateLimit(c.env, limitKey, SIGN_INS_PER_HOUR, HOUR_MS)) {
      throw new HTTPException(429, {
        message: "Too many Cloudflare sign-ins. Try again in an hour.",
      });
    }
    const choice = { accountId, replaceKey };
    const signIn = await startSignIn(c.env, config, caller, choice);
    return signIn ? respond(c, signIn) : notAvailable(c);
  });

  for (const route of [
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
