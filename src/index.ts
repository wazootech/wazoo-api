import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import type { AppEnv, Bindings } from "./env";
import { registerAuthRoutes } from "./routes/auth";
import { registerBillingRoutes, stripeWebhook } from "./routes/billing";
import { registerHealthRoutes } from "./routes/health";
import { registerTokensRoutes } from "./routes/tokens";
import { registerUsageRoutes } from "./routes/usage";
import { registerUsersRoutes } from "./routes/users";
import { registerEmbeddingProviderRoutes } from "./routes/embedding-providers";
import { registerWorldsRoutes } from "./routes/worlds";
import { registerMcpRoute } from "./routes/mcp";
import { registerAdminRoutes } from "./routes/admin";
import { registerPlanRoutes } from "./routes/plans";
import { registerCheckoutRoutes } from "./routes/checkout";
import { finishGivenUp } from "./lib/cloudflare/given-up";
import { fillStorageIds } from "./lib/cloudflare/storage-ids";
import { registerCloudflareRoutes } from "./routes/cloudflare";
import { corsOrigin } from "./lib/cors-origin";
import { errorHandler, requireAuth } from "./lib/http";
import { deleteEndedLimits } from "./lib/ended-limits";
import { runHourlyJobs } from "./lib/hourly-jobs";
import { cleanUpPrivateData } from "./lib/privacy-cleanup";
import { repeatSuspensions } from "./lib/repeat-suspensions";
import { alertOnDatabaseSize } from "./lib/size-alert";

const app = new OpenAPIHono<AppEnv>();

app.use(
  "*",
  cors({
    // c.env is undefined for app.request() without bindings (tests).
    origin: (origin, c) =>
      corsOrigin(origin, (c.env as AppEnv["Bindings"] | undefined)?.WAZOO_ENV),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    exposeHeaders: ["RateLimit-Policy", "RateLimit", "Retry-After"],
    maxAge: 86400,
  }),
);

// Capacity quotas have no reset time. Advise a minimum backoff without
// overriding a timed limiter's more precise retry interval.
app.use("*", async (c, next) => {
  await next();
  if (c.res.status === 429 && !c.res.headers.has("Retry-After"))
    c.header("Retry-After", "60");
});

app.onError(errorHandler);
app.notFound((c) =>
  c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404),
);

app.openAPIRegistry.registerComponent(
  "securitySchemes",
  "bearerPlatformToken",
  {
    type: "http",
    scheme: "bearer",
    bearerFormat: "wzp",
    description: "Wazoo platform API token.",
  },
);

registerHealthRoutes(app);
app.route("/", stripeWebhook);
registerAuthRoutes(app);

app.use("/v1/*", requireAuth);
registerUsersRoutes(app);
registerEmbeddingProviderRoutes(app);
registerWorldsRoutes(app);
registerTokensRoutes(app);
registerUsageRoutes(app);
registerBillingRoutes(app);
registerAdminRoutes(app);
registerPlanRoutes(app);
registerCheckoutRoutes(app);
registerCloudflareRoutes(app);

app.use("/mcp", requireAuth);
registerMcpRoute(app);

/**
 * openApiDocOptions is the OpenAPI document configuration. It is the single
 * source of truth for the served spec (GET /openapi.json) and the committed
 * snapshot in openapi/openapi.json, so the two cannot drift apart.
 */
export const openApiDocOptions = {
  openapi: "3.0.0",
  info: {
    title: "Wazoo Platform API",
    version: "0.1.0",
    description:
      "Management-plane API for Wazoo users, Worlds, platform tokens, usage, limits, and beta billing.",
  },
  servers: [
    { url: "https://api.wazoo.dev", description: "Wazoo Platform API" },
  ],
  security: [{ bearerPlatformToken: [] }],
};

app.doc("/openapi.json", openApiDocOptions);

/** The Worker: the API, and the hourly jobs. */
export default Object.assign(app, {
  scheduled: (_event: unknown, env: Bindings) =>
    runHourlyJobs(env, [
      alertOnDatabaseSize,
      repeatSuspensions,
      cleanUpPrivateData,
      deleteEndedLimits,
      finishGivenUp,
      fillStorageIds,
    ]),
});
