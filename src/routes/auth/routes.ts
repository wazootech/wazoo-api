import { createRoute, z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import {
  ErrorResponseSchema,
  LoginRequestSchema,
  LoginResponseSchema,
  VerifyRequestSchema,
  VerifyResponseSchema,
  WorkosSessionRequestSchema,
  WorkosSessionResponseSchema,
} from "../../lib/schemas";

export const jsonError = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorResponseSchema } },
});

export const loginRoute = createRoute({
  method: "post",
  path: "/v1/auth/login",
  tags: ["Auth"],
  operationId: "login",
  summary: "Start magic-link login",
  description:
    "Sends a one-time code to an email. Unauthenticated; limited to 5 requests per minute per IP and 5 per hour per email. Every outcome (missing email, rate-limited, unconfigured) returns 200 `{ ok: true }`, so the endpoint does not reveal which emails have an account.",
  "x-mint": { metadata: { title: "Start magic-link login" } },
  security: [],
  request: {
    body: {
      content: { "application/json": { schema: LoginRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Request accepted",
      content: { "application/json": { schema: LoginResponseSchema } },
    },
  },
});

export const verifyRoute = createRoute({
  method: "post",
  path: "/v1/auth/verify",
  tags: ["Auth"],
  operationId: "verifyLogin",
  summary: "Redeem login code for a session token",
  description:
    "Redeems the WorkOS magic-auth code and mints a `wzp_` session token. Unauthenticated; limited to 10 requests per minute per IP and 10 per hour per email.",
  "x-mint": { metadata: { title: "Redeem login code" } },
  security: [],
  request: {
    body: {
      content: { "application/json": { schema: VerifyRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Session token",
      content: { "application/json": { schema: VerifyResponseSchema } },
    },
    400: jsonError(
      "INVALID_ARGUMENT, INVALID_CODE, EXPIRED, AGE_GATE_REQUIRED, COUNTRY_REQUIRED, COUNTRY_NOT_AVAILABLE, or ALPHA_FULL",
    ),
    401: jsonError("Authentication failed"),
    429: jsonError("Too many attempts"),
    500: jsonError("Auth is not configured"),
  },
});

export const workosRoute = createRoute({
  method: "post",
  path: "/v1/auth/workos",
  tags: ["Auth"],
  operationId: "mintWorkosSession",
  summary: "Mint a console session token (admin)",
  description:
    "Admin-only. Mints a 30-day console session token for an arbitrary email, creating the user when needed. Requires the `admin` scope.",
  "x-mint": { metadata: { title: "Mint console session token" } },
  security: [{ bearerPlatformToken: [] }],
  request: {
    body: {
      content: { "application/json": { schema: WorkosSessionRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Console session token",
      content: { "application/json": { schema: WorkosSessionResponseSchema } },
    },
    400: jsonError(
      "INVALID_ARGUMENT, AGE_GATE_REQUIRED, COUNTRY_REQUIRED, COUNTRY_NOT_AVAILABLE, or ALPHA_FULL",
    ),
    401: jsonError("Missing or invalid platform token"),
    403: jsonError("Admin scope required"),
  },
});

// Same contract as `workosRoute`, plus the 308 hop. Clients that follow the
// redirect still receive 201/400/401/403, so those responses stay documented
// and dropping them would be a breaking schema change for existing consumers.
export const workosSessionLegacyRoute = createRoute({
  ...workosRoute,
  path: "/v1/auth/workos-session",
  operationId: "createWorkosSession",
  deprecated: true,
  summary: "Mint a console session token (deprecated path)",
  description:
    "Deprecated: use `POST /v1/auth/workos`. This path replies with a 308 redirect to it, which keeps the method and body. Admin-only; requires the `admin` scope.",
  "x-mint": { metadata: { title: "Mint console session token (deprecated)" } },
  responses: {
    ...workosRoute.responses,
    308: {
      description: "Permanent redirect to `/v1/auth/workos`",
      headers: z.object({ Location: z.string() }),
    },
  },
});

// These handlers parse bodies leniently (a malformed body is treated as
// empty) and sit ahead of the /v1/* auth middleware. They are registered
// with plain `app.post` and documented via the registry so that adding the
// OpenAPI metadata cannot change runtime validation behavior.
export function registerAuthDocs(app: OpenAPIHono<AppEnv>) {
  for (const route of [
    loginRoute,
    verifyRoute,
    workosRoute,
    workosSessionLegacyRoute,
  ]) {
    app.openAPIRegistry.registerPath(route);
  }
}
