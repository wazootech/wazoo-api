import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { disconnect, startEmpty } from "../../lib/cloudflare/leave";
import { recheck } from "../../lib/cloudflare/recheck";
import { connectionView } from "../../lib/cloudflare/view";
import { disconnectRoute, recheckRoute, startEmptyRoute } from "./routes";
import { attempt, audit, requireUser } from "./shared";

/**
 * registerLeaveRoutes adds the changes that need no sign-in at Cloudflare. They
 * also work while connecting is turned off.
 */
export function registerLeaveRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(recheckRoute, async (c) => {
    const { userUid } = requireUser(c, "write");
    return attempt(c, async () => {
      const changed = await recheck(c.env, userUid);
      return connectionView(c.env, userUid, changed);
    });
  });

  app.openapi(startEmptyRoute, async (c) => {
    const { userUid } = requireUser(c, "write");
    const { lostWorlds } = c.req.valid("json");
    return attempt(c, async () => {
      await startEmpty(c.env, userUid, lostWorlds);
      await audit(c, "cloudflare.start_empty", userUid);
      return connectionView(c.env, userUid);
    });
  });

  app.openapi(disconnectRoute, async (c) => {
    const { userUid } = requireUser(c, "write");
    return attempt(c, async () => {
      if (await disconnect(c.env, userUid)) {
        await audit(c, "cloudflare.disconnect", userUid);
      }
      return connectionView(c.env, userUid);
    });
  });
}
