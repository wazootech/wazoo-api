import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { ConnectError, connectErrorResponse } from "../lib/cloudflare/errors";
import { oauthConfig } from "../lib/cloudflare/oauth";
import { finishSignIn } from "../lib/cloudflare/setup";
import { connectionView } from "../lib/cloudflare/view";
import { recordAdminAudit } from "../lib/audit";
import type { CloudflareConnection } from "./cloudflare/schemas";
import { startSignIn, type Caller } from "../lib/cloudflare/sign-ins";
import { ACCESS_NOTICE, type AccessReport } from "../lib/cloudflare/tokens";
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

/** Answers with the connection, or with the reason why it failed. */
async function attempt(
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

/** registerCloudflareRoutes adds the endpoints of a user's own Cloudflare account. */
export function registerCloudflareRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(getConnectionRoute, async (c) => {
    const { userUid } = requireUser(c, "read");
    return attempt(c, async () => {
      const connection = await connectionView(c.env, userUid);
      if (connection.state === "NOT_CONNECTED" && !oauthConfig(c.env)) {
        throw new ConnectError("CLOUDFLARE_NOT_AVAILABLE");
      }
      return connection;
    });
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

  app.openapi(finishSignInRoute, async (c) => {
    const caller = requireUser(c, "write");
    const config = oauthConfig(c.env);
    if (!config) return notAvailable(c);
    const back = c.req.valid("json");
    const report: AccessReport = { mayRemain: false };
    const setup = finishSignIn(c.env, config, caller, back, report).then(() =>
      recordAdminAudit(c, {
        action: "cloudflare.connect",
        targetResourceName: `users/${caller.userUid}`,
      }),
    );
    // Keeps it running for a while when the user closes the tab.
    c.executionCtx.waitUntil(setup.catch(() => {}));
    try {
      await setup;
      const connection = await connectionView(c.env, caller.userUid);
      const accessNotice = report.mayRemain ? ACCESS_NOTICE : null;
      return respond(c, { connection, accessNotice });
    } catch (error) {
      if (!(error instanceof ConnectError)) throw error;
      if (report.mayRemain) error.accessNotice = ACCESS_NOTICE;
      return connectErrorResponse(c, error);
    }
  });

  for (const route of [recheckRoute, startEmptyRoute, disconnectRoute]) {
    app.openapi(route, (c) => {
      requireUser(c, "write");
      return notAvailable(c);
    });
  }
}
