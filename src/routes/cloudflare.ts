import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../env";
import { requireScope, respond } from "../lib/http";
import {
  disconnectRoute,
  finishSignInRoute,
  getConnectionRoute,
  startEmptyRoute,
  startSignInRoute,
} from "./cloudflare/routes";

/** The calling user. Admin tokens have no Cloudflare account to connect. */
function requireUser(c: Context<AppEnv>, scope: string): string {
  requireScope(c, scope);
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
    requireUser(c, "users.read");
    return notAvailable(c);
  });
  for (const route of [
    startSignInRoute,
    finishSignInRoute,
    startEmptyRoute,
    disconnectRoute,
  ]) {
    app.openapi(route, (c) => {
      requireUser(c, "cloudflare.write");
      return notAvailable(c);
    });
  }
}
