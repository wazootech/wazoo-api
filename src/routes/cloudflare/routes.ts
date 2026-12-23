import { createRoute } from "@hono/zod-openapi";
import {
  CloudflareConnectionResponseSchema,
  CloudflareErrorSchema,
  FinishSignInBodySchema,
  SignInSchema,
  StartEmptyBodySchema,
  StartSignInBodySchema,
} from "./schemas";

const PATH = "/v1/users/me/cloudflare";

const common = {
  tags: ["Cloudflare"],
  security: [{ bearerPlatformToken: [] }],
};

const failure = (description: string) => ({
  description,
  content: { "application/json": { schema: CloudflareErrorSchema } },
});

const jsonBody = <T>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});

const connection = {
  description: "The connection",
  content: {
    "application/json": { schema: CloudflareConnectionResponseSchema },
  },
};

const shared = {
  401: failure("Not signed in as a user."),
  403: failure(
    "The token lacks the scope (PERMISSION_DENIED). Changes need `cloudflare.write`, which console sessions have. A session from before this feature lacks it: sign in to Wazoo again.",
  ),
  503: failure(
    "Connecting Cloudflare is not available here (CLOUDFLARE_NOT_AVAILABLE).",
  ),
};

export const getConnectionRoute = createRoute({
  ...common,
  method: "get",
  path: PATH,
  operationId: "getCloudflareConnection",
  summary: "Show the connected Cloudflare account",
  description:
    "Checks the connection each time. Without one, `state` is NOT_CONNECTED. When a check fails, this still returns 200 with the reason in `problem`: CLOUDFLARE_DAILY_LIMIT, CLOUDFLARE_WORKER_UNREACHABLE, CLOUDFLARE_WORKER_REFUSED, CLOUDFLARE_WORKER_OUTDATED or CLOUDFLARE_DATABASE_MISMATCH. After a failed setup or update, `problem` has the code that it returned, or CLOUDFLARE_SETUP_INTERRUPTED when it was cut off.",
  "x-mint": { metadata: { title: "Get Cloudflare connection" } },
  responses: {
    200: connection,
    ...shared,
    502: failure("The worlds data API didn't answer (WORLDS_UNAVAILABLE)."),
  },
});

export const startSignInRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/sign-in`,
  operationId: "startCloudflareSignIn",
  summary: "Start a Cloudflare sign-in",
  description:
    "The one way to connect, continue a failed setup, update and reconnect: what happens depends on the connection. Send the user to `url`. Cloudflare returns them to the console, which calls finishCloudflareSignIn with the same session. If they decline, Cloudflare returns `error=access_denied` without a code, and there is nothing to finish.",
  "x-mint": { metadata: { title: "Start Cloudflare sign-in" } },
  request: { body: jsonBody(StartSignInBodySchema) },
  responses: {
    200: {
      description: "Where to send the user",
      content: { "application/json": { schema: SignInSchema } },
    },
    ...shared,
    409: failure("A setup is still running (CLOUDFLARE_SETUP_RUNNING)."),
    429: failure("Too many sign-ins (RESOURCE_EXHAUSTED)."),
  },
});

export const finishSignInRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/finish`,
  operationId: "finishCloudflareSignIn",
  summary: "Finish a Cloudflare sign-in and set up the connection",
  description:
    "Creates or updates the database, the search index if allowed, and the small Worker. This can take over a minute. If the request is dropped, `getCloudflareConnection` says how it went: SETTING_UP lasts 2 minutes at most. Wazoo's access to the Cloudflare account ends when the setup ends, also after an error. Any error can be tried again with a new sign-in, without duplicates.",
  "x-mint": { metadata: { title: "Finish Cloudflare sign-in" } },
  request: { body: jsonBody(FinishSignInBodySchema) },
  responses: {
    200: connection,
    ...shared,
    400: failure(
      "The return is forged, expired, already used or from another session (CLOUDFLARE_SIGN_IN_INVALID).",
    ),
    409: failure(
      "The user has to act: CLOUDFLARE_ACCOUNT_CHOICE_NEEDED (choose one of `accounts` and sign in again), CLOUDFLARE_ACCOUNT_MISMATCH (worlds are stored in the account that was connected before, so only that one can be used), CLOUDFLARE_DISCONNECT_FIRST (another account is still connected), CLOUDFLARE_NO_ACCOUNT, CLOUDFLARE_PERMISSION_MISSING, CLOUDFLARE_SUBDOMAIN_MISSING (open Workers in the Cloudflare dashboard once), CLOUDFLARE_LIMIT_REACHED (the plan allows no more databases, indexes or Workers), CLOUDFLARE_NAME_TAKEN (something that Wazoo did not create has the name), CLOUDFLARE_DATABASE_LOST or CLOUDFLARE_SETUP_RUNNING.",
    ),
    502: failure(
      "CLOUDFLARE_SIGN_IN_FAILED, CLOUDFLARE_SETUP_FAILED, CLOUDFLARE_WORKER_UNREACHABLE (a new Worker can take a few minutes), CLOUDFLARE_WORKER_REFUSED, CLOUDFLARE_WORKER_OUTDATED, CLOUDFLARE_DATABASE_MISMATCH or WORLDS_UNAVAILABLE.",
    ),
  },
});

export const startEmptyRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/start-empty`,
  operationId: "startEmptyCloudflareDatabase",
  summary: "Give up the worlds of a deleted database and start empty",
  description:
    "Only for the state DATABASE_LOST, after the user reconnected and explicitly confirmed it. Removes the lost worlds from the account for good and uses the new, empty database. A normal reconnect never does this.",
  "x-mint": { metadata: { title: "Start empty after a lost database" } },
  request: { body: jsonBody(StartEmptyBodySchema) },
  responses: {
    200: connection,
    ...shared,
    409: failure(
      "CLOUDFLARE_DATABASE_NOT_LOST, or CLOUDFLARE_LOST_WORLDS_CHANGED: show the new `worldCount` and ask again.",
    ),
    502: failure(
      "The Worker or database can't be used (the codes of `problem`), or WORLDS_UNAVAILABLE.",
    ),
  },
});

export const disconnectRoute = createRoute({
  ...common,
  method: "delete",
  path: PATH,
  operationId: "disconnectCloudflare",
  summary: "Disconnect the Cloudflare account",
  description:
    "Deletes Wazoo's key. Deletes nothing in the Cloudflare account: `resources` in the answer says what is left there. The worlds stay listed as disconnected until the same account is connected again. Safe to repeat.",
  "x-mint": { metadata: { title: "Disconnect Cloudflare" } },
  responses: {
    200: connection,
    ...shared,
    409: failure("A setup is still running (CLOUDFLARE_SETUP_RUNNING)."),
    502: failure("The worlds data API didn't answer (WORLDS_UNAVAILABLE)."),
  },
});
