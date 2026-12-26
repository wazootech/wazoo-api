import type { OpenAPIHono } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { ConnectError, connectErrorResponse } from "../lib/cloudflare/errors";
import { oauthConfig } from "../lib/cloudflare/oauth";
import { finishSignIn } from "../lib/cloudflare/setup";
import { startSignIn } from "../lib/cloudflare/sign-ins";
import { ACCESS_NOTICE, type AccessReport } from "../lib/cloudflare/tokens";
import { connectionView } from "../lib/cloudflare/view";
import { respond } from "../lib/http";
import { rateLimit } from "../lib/ratelimit";
import { registerLeaveRoutes } from "./cloudflare/leave";
import {
  finishSignInRoute,
  getConnectionRoute,
  startSignInRoute,
} from "./cloudflare/routes";
import { attempt, audit, notAvailable, requireUser } from "./cloudflare/shared";

const HOUR_MS = 60 * 60 * 1000;
const SIGN_INS_PER_HOUR = 20;

/** registerCloudflareRoutes adds the endpoints of a user's own Cloudflare account. */
export function registerCloudflareRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(getConnectionRoute, async (c) => {
    const { userUid } = requireUser(c, "read");
    return attempt(c, async () => {
      const connection = await connectionView(c.env, userUid);
      if (
        connection.state === "NOT_CONNECTED" &&
        !(await oauthConfig(c.env, userUid))
      ) {
        throw new ConnectError("CLOUDFLARE_NOT_AVAILABLE");
      }
      return connection;
    });
  });

  app.openapi(startSignInRoute, async (c) => {
    const caller = requireUser(c, "write");
    const { accountId = null, replaceKey } = c.req.valid("json");
    const config = await oauthConfig(c.env, caller.userUid);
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
    const config = await oauthConfig(c.env, caller.userUid);
    if (!config) return notAvailable(c);
    const back = c.req.valid("json");
    const report: AccessReport = { mayRemain: false };
    const setup = finishSignIn(c.env, config, caller, back, report).then(
      async (finished) => {
        await audit(c, "cloudflare.connect", caller.userUid);
        return finished;
      },
    );
    // Keeps it running for a while when the user closes the tab.
    c.executionCtx.waitUntil(setup.catch(() => {}));
    try {
      const { connection: changed, databaseRestored } = await setup;
      const { userUid } = caller;
      const connection = await connectionView(c.env, userUid, changed);
      const accessNotice = report.mayRemain ? ACCESS_NOTICE : null;
      return respond(c, { connection, accessNotice, databaseRestored });
    } catch (error) {
      if (!(error instanceof ConnectError)) throw error;
      if (report.mayRemain) error.accessNotice = ACCESS_NOTICE;
      return connectErrorResponse(c, error);
    }
  });

  registerLeaveRoutes(app);
}
